import { createHash, randomBytes, randomUUID } from "node:crypto";
import { basename, extname } from "node:path";
import type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";
import { Router } from "express";
import { ObjectId, type Document } from "mongodb";
import multer from "multer";
import yauzl from "yauzl";
import {
  getAuthenticatedTenantId,
  getAuthenticatedUserId,
  requireAuthenticatedUser,
  requireTenantMembership,
} from "./auth";
import { getDatabase, getMongoClient } from "./database";
import { getStorage } from "./storage";

const FILES_COLLECTION = "campusdrive_file_versions";
const SHARES_COLLECTION = "campusdrive_share_links";
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_TENANT_BYTES = 15 * 1024 * 1024;
const MAX_VERSIONS_PER_FILE = 3;
const SHARE_LINK_TTL_MS = 10 * 60 * 1000;
const SHARE_TOKEN_BYTES = 32;
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ALLOWED_MIME_BY_EXTENSION: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".docx": DOCX_MIME,
};

interface CampusDriveFileVersion extends Document {
  _id: ObjectId;
  tenantId: string;
  fileId: string;
  version: number;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string;
  createdAt: Date;
  uploadedBy?: ObjectId;
}

interface StorageBackup {
  storagePath: string;
  contentType: string;
  contents: Buffer;
}

interface FileListSummary extends Document {
  fileId: string;
  version: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: Date;
  versionCount: number;
}

interface CampusDriveShareLink extends Document {
  _id: ObjectId;
  tokenHash: string;
  tenantId: string;
  fileId: string;
  version: number;
  createdBy: ObjectId;
  createdAt: Date;
  expiresAt: Date;
  downloadCount: number;
  lastDownloadedAt?: Date;
}

class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

class UnsupportedFileError extends Error {}

const router = Router();
const shareRouter = Router();
const tenantLocks = new Map<string, Promise<void>>();

const fileUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: 1,
  },
  fileFilter: (_request, file, callback) => {
    const extension = extname(file.originalname).toLowerCase();
    const expectedMimeType = ALLOWED_MIME_BY_EXTENSION[extension];

    if (!expectedMimeType || file.mimetype !== expectedMimeType) {
      callback(new UnsupportedFileError("Unsupported file type."));
      return;
    }

    callback(null, true);
  },
});

function collection() {
  return getDatabase().collection<CampusDriveFileVersion>(FILES_COLLECTION);
}

function shareCollection() {
  return getDatabase().collection<CampusDriveShareLink>(SHARES_COLLECTION);
}

function hashShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function initializeFileStore(): Promise<void> {
  await collection().createIndex(
    { tenantId: 1, fileId: 1, version: 1 },
    { unique: true },
  );
  await collection().createIndex({ tenantId: 1, createdAt: -1 });
  await collection().createIndex({
    tenantId: 1,
    originalName: 1,
    createdAt: -1,
  });
  await shareCollection().createIndex({ tokenHash: 1 }, { unique: true });
  await shareCollection().createIndex({ tenantId: 1, createdAt: -1 });
}

function asyncRoute(
  handler: (
    request: Request,
    response: Response,
    next: NextFunction,
  ) => Promise<void>,
): RequestHandler {
  return (request, response, next) => {
    void handler(request, response, next).catch(next);
  };
}

function getTenantId(response: Response): string {
  return getAuthenticatedTenantId(response);
}

async function withTenantLock<T>(
  tenantId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = tenantLocks.get(tenantId) ?? Promise.resolve();
  let release = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  tenantLocks.set(tenantId, current);
  await previous;

  try {
    return await operation();
  } finally {
    release();
    if (tenantLocks.get(tenantId) === current) {
      tenantLocks.delete(tenantId);
    }
  }
}

function cleanFileName(originalName: string): string {
  const fileName = basename(originalName.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 255);

  if (!fileName || fileName === "." || fileName === "..") {
    throw new UnsupportedFileError("The uploaded file needs a valid filename.");
  }

  return fileName;
}

function hasSignature(buffer: Buffer, signature: Buffer): boolean {
  return buffer.length >= signature.length &&
    buffer.subarray(0, signature.length).equals(signature);
}

function isDocx(buffer: Buffer): Promise<boolean> {
  if (!hasSignature(buffer, Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let completed = false;
    let zipFile: yauzl.ZipFile | undefined;
    let entryCount = 0;
    let hasContentTypes = false;
    let hasDocument = false;

    const finish = (isValid: boolean) => {
      if (completed) {
        return;
      }

      completed = true;
      if (zipFile?.isOpen) {
        zipFile.close();
      }
      resolve(isValid);
    };

    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true },
      (error, openedZipFile) => {
        if (error || !openedZipFile) {
          finish(false);
          return;
        }

        zipFile = openedZipFile;
        zipFile.on("error", () => finish(false));
        zipFile.on("end", () => finish(hasContentTypes && hasDocument));
        zipFile.on("entry", (entry) => {
          entryCount += 1;
          if (entryCount > 10_000) {
            finish(false);
            return;
          }

          if (entry.fileName === "[Content_Types].xml") {
            hasContentTypes = true;
          }
          if (entry.fileName === "word/document.xml") {
            hasDocument = true;
          }

          if (hasContentTypes && hasDocument) {
            finish(true);
          } else {
            zipFile?.readEntry();
          }
        });
        zipFile.readEntry();
      },
    );
  });
}

async function validateFileContents(
  file: Express.Multer.File,
): Promise<void> {
  const extension = extname(file.originalname).toLowerCase();
  let valid = false;

  if (extension === ".pdf") {
    valid = file.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  } else if (extension === ".png") {
    valid = hasSignature(
      file.buffer,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  } else if (extension === ".jpg" || extension === ".jpeg") {
    valid = hasSignature(file.buffer, Buffer.from([0xff, 0xd8, 0xff]));
  } else if (extension === ".docx") {
    valid = await isDocx(file.buffer);
  }

  if (!valid) {
    throw new UnsupportedFileError(
      "The file contents do not match an allowed PDF, PNG, JPG, or DOCX file.",
    );
  }
}

async function getStorageBackups(
  records: CampusDriveFileVersion[],
): Promise<StorageBackup[]> {
  return Promise.all(
    records.map(async (record) => {
      const { data, error } = await getStorage().download(record.storagePath);

      if (error || !data) {
        throw new HttpError(
          502,
          "Could not safely update the stored file versions. No metadata was changed.",
        );
      }

      return {
        storagePath: record.storagePath,
        contentType: record.contentType,
        contents: Buffer.from(await data.arrayBuffer()),
      };
    }),
  );
}

async function restoreStorageBackups(
  backups: StorageBackup[],
): Promise<void> {
  for (const backup of backups) {
    const { error } = await getStorage().upload(
      backup.storagePath,
      backup.contents,
      { contentType: backup.contentType, upsert: true },
    );

    if (error) {
      throw new Error("Could not restore a previous private file version.");
    }
  }
}

async function removeStoredObjects(paths: string[]): Promise<void> {
  if (paths.length === 0) {
    return;
  }

  const { error } = await getStorage().remove(paths);
  if (error) {
    throw new HttpError(502, "Supabase Storage could not remove the file.");
  }
}

async function cleanupNewObject(storagePath: string): Promise<void> {
  await removeStoredObjects([storagePath]);
}

async function runMetadataTransaction(
  operation: (session: import("mongodb").ClientSession) => Promise<void>,
): Promise<void> {
  const session = getMongoClient().startSession();

  try {
    await session.withTransaction(() => operation(session));
  } finally {
    await session.endSession();
  }
}

function publicFileDetails(record: CampusDriveFileVersion) {
  return {
    fileId: record.fileId,
    version: record.version,
    fileName: record.originalName,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
    createdAt: record.createdAt,
  };
}

async function uploadVersion(
  tenantId: string,
  userId: ObjectId,
  requestedFileId: string | undefined,
  file: Express.Multer.File,
): Promise<CampusDriveFileVersion> {
  return withTenantLock(tenantId, async () => {
    const files = collection();
    const originalName = cleanFileName(file.originalname);
    const fileId = requestedFileId ??
      (await files
        .find({ tenantId, originalName })
        .sort({ createdAt: -1, version: -1 })
        .limit(1)
        .next())?.fileId ??
      randomUUID();
    const existingVersions = await files
      .find({ tenantId, fileId })
      .sort({ version: -1 })
      .toArray();

    if (requestedFileId && existingVersions.length === 0) {
      throw new HttpError(404, "File not found for this tenant.");
    }

    const nextVersion = (existingVersions[0]?.version ?? 0) + 1;
    const record: CampusDriveFileVersion = {
      _id: new ObjectId(),
      tenantId,
      fileId,
      version: nextVersion,
      originalName,
      contentType: file.mimetype,
      sizeBytes: file.size,
      storagePath: `${tenantId}/${fileId}/v${nextVersion}-${randomUUID()}${extname(file.originalname).toLowerCase()}`,
      createdAt: new Date(),
      uploadedBy: userId,
    };

    const versionsAfterUpload = [...existingVersions, record].sort(
      (left, right) => left.version - right.version,
    );
    const pruneCount = Math.max(
      0,
      versionsAfterUpload.length - MAX_VERSIONS_PER_FILE,
    );
    const prunedVersions = versionsAfterUpload.slice(0, pruneCount);

    const usage = await files
      .aggregate<{ _id: null; totalBytes: number }>([
        { $match: { tenantId } },
        { $group: { _id: null, totalBytes: { $sum: "$sizeBytes" } } },
      ])
      .next();
    const usedBytes = usage?.totalBytes ?? 0;
    const freedBytes = prunedVersions.reduce(
      (total, oldVersion) => total + oldVersion.sizeBytes,
      0,
    );

    if (usedBytes + record.sizeBytes - freedBytes > MAX_TENANT_BYTES) {
      throw new HttpError(
        413,
        "This upload would exceed the tenant's 15 MB total file storage quota.",
      );
    }

    const backups = await getStorageBackups(prunedVersions);
    let newObjectUploaded = false;
    let oldObjectsRemovalAttempted = false;

    try {
      const { error: uploadError } = await getStorage().upload(
        record.storagePath,
        file.buffer,
        { contentType: record.contentType, upsert: false },
      );

      if (uploadError) {
        throw new HttpError(502, "Supabase Storage could not save the file.");
      }
      newObjectUploaded = true;

      if (prunedVersions.length > 0) {
        oldObjectsRemovalAttempted = true;
        await removeStoredObjects(
          prunedVersions.map((oldVersion) => oldVersion.storagePath),
        );
      }

      await runMetadataTransaction(async (session) => {
        if (prunedVersions.length > 0) {
          await files.deleteMany(
            {
              tenantId,
              _id: { $in: prunedVersions.map((oldVersion) => oldVersion._id) },
            },
            { session },
          );
        }
        await files.insertOne(record, { session });
      });

      return record;
    } catch (error) {
      const cleanupFailed: string[] = [];

      if (oldObjectsRemovalAttempted) {
        try {
          await restoreStorageBackups(backups);
        } catch {
          cleanupFailed.push("previous version restoration");
        }
      }

      if (newObjectUploaded) {
        try {
          await cleanupNewObject(record.storagePath);
        } catch {
          cleanupFailed.push("new file cleanup");
        }
      }

      if (cleanupFailed.length > 0) {
        throw new HttpError(
          500,
          "File rollback could not be completed. Contact the administrator before retrying.",
        );
      }

      throw error;
    }
  });
}

function parseVersion(queryValue: unknown): number | undefined {
  if (queryValue === undefined) {
    return undefined;
  }

  if (
    typeof queryValue !== "string" ||
    !/^[1-9]\d*$/.test(queryValue) ||
    !Number.isSafeInteger(Number(queryValue))
  ) {
    throw new HttpError(400, "Version must be a positive whole number.");
  }

  return Number(queryValue);
}

function getFileId(parameter: string | string[] | undefined): string {
  if (typeof parameter !== "string" || !UUID_PATTERN.test(parameter)) {
    throw new HttpError(400, "File ID must be a valid UUID.");
  }

  return parameter;
}

router.post(
  "/",
  requireAuthenticatedUser,
  requireTenantMembership(),
  fileUpload.single("file"),
  asyncRoute(async (request, response) => {
    const file = request.file;
    if (!file) {
      throw new HttpError(400, "Attach one file in the multipart field named file.");
    }

    await validateFileContents(file);
    const record = await uploadVersion(
      getTenantId(response),
      getAuthenticatedUserId(response),
      undefined,
      file,
    );
    response.status(201).json(publicFileDetails(record));
  }),
);

router.post(
  "/:fileId/versions",
  requireAuthenticatedUser,
  requireTenantMembership(),
  fileUpload.single("file"),
  asyncRoute(async (request, response) => {
    const fileId = getFileId(request.params.fileId);

    const file = request.file;
    if (!file) {
      throw new HttpError(400, "Attach one file in the multipart field named file.");
    }

    await validateFileContents(file);
    const record = await uploadVersion(
      getTenantId(response),
      getAuthenticatedUserId(response),
      fileId,
      file,
    );

    response.status(201).json(publicFileDetails(record));
  }),
);

router.post(
  "/:fileId/share",
  requireAuthenticatedUser,
  requireTenantMembership(),
  asyncRoute(async (request, response) => {
    const fileId = getFileId(request.params.fileId);
    const tenantId = getTenantId(response);
    const userId = getAuthenticatedUserId(response);
    const share = await withTenantLock(tenantId, async () => {
      const record = await collection()
        .find({ tenantId, fileId })
        .sort({ version: -1 })
        .limit(1)
        .next();

      if (!record) {
        throw new HttpError(404, "File not found for this tenant.");
      }

      const token = randomBytes(SHARE_TOKEN_BYTES).toString("base64url");
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + SHARE_LINK_TTL_MS);
      await shareCollection().insertOne({
        _id: new ObjectId(),
        tokenHash: hashShareToken(token),
        tenantId,
        fileId,
        version: record.version,
        createdBy: userId,
        createdAt,
        expiresAt,
        downloadCount: 0,
      });

      return { token, version: record.version, expiresAt };
    });

    response.status(201).json(share);
  }),
);

router.get(
  "/",
  requireAuthenticatedUser,
  requireTenantMembership(),
  asyncRoute(async (_request, response) => {
    const tenantId = getTenantId(response);
    const files = await collection()
      .aggregate<FileListSummary>([
        { $match: { tenantId } },
        { $sort: { version: -1 } },
        {
          $group: {
            _id: "$fileId",
            latest: { $first: "$$ROOT" },
            versionCount: { $sum: 1 },
          },
        },
        { $sort: { "latest.createdAt": -1 } },
        {
          $project: {
            _id: 0,
            fileId: "$latest.fileId",
            version: "$latest.version",
            fileName: "$latest.originalName",
            contentType: "$latest.contentType",
            sizeBytes: "$latest.sizeBytes",
            createdAt: "$latest.createdAt",
            versionCount: 1,
          },
        },
      ])
      .toArray();

    response.json({ files });
  }),
);

router.get(
  "/:fileId",
  requireAuthenticatedUser,
  requireTenantMembership(),
  asyncRoute(async (request, response) => {
    const fileId = getFileId(request.params.fileId);

    const records = await withTenantLock(getTenantId(response), () =>
      collection()
        .find({ tenantId: getTenantId(response), fileId })
        .sort({ version: -1 })
        .toArray(),
    );

    if (records.length === 0) {
      throw new HttpError(404, "File not found for this tenant.");
    }

    response.json({
      fileId,
      versions: records.map(publicFileDetails),
    });
  }),
);

router.get(
  "/:fileId/download",
  requireAuthenticatedUser,
  requireTenantMembership(),
  asyncRoute(async (request, response) => {
    const fileId = getFileId(request.params.fileId);

    const tenantId = getTenantId(response);
    const version = parseVersion(request.query.version);
    const downloadedFile = await withTenantLock(tenantId, async () => {
      const query = version === undefined
        ? { tenantId, fileId }
        : { tenantId, fileId, version };

      const record = await collection()
        .find(query)
        .sort({ version: -1 })
        .limit(1)
        .next();

      if (!record) {
        throw new HttpError(404, "File version not found for this tenant.");
      }

      const { data, error } = await getStorage().download(record.storagePath);
      if (error || !data) {
        throw new HttpError(502, "The private file could not be downloaded.");
      }

      return {
        record,
        contents: Buffer.from(await data.arrayBuffer()),
      };
    });

    response.setHeader("Content-Type", downloadedFile.record.contentType);
    response.setHeader("Content-Length", downloadedFile.contents.length);
    response.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(downloadedFile.record.originalName)}`,
    );
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(downloadedFile.contents);
  }),
);

router.delete(
  "/:fileId",
  requireAuthenticatedUser,
  requireTenantMembership(["owner"]),
  asyncRoute(async (request, response) => {
    const fileId = getFileId(request.params.fileId);

    const tenantId = getTenantId(response);
    const deletedCount = await withTenantLock(tenantId, async () => {
      const files = collection();
      const records = await files.find({ tenantId, fileId }).toArray();

      if (records.length === 0) {
        throw new HttpError(404, "File not found for this tenant.");
      }

      const backups = await getStorageBackups(records);
      let removalAttempted = false;

      try {
        removalAttempted = true;
        await removeStoredObjects(records.map((record) => record.storagePath));
        await runMetadataTransaction(async (session) => {
          await files.deleteMany({ tenantId, fileId }, { session });
        });
      } catch (error) {
        if (removalAttempted) {
          try {
            await restoreStorageBackups(backups);
          } catch {
            throw new HttpError(
              500,
              "Delete rollback could not be completed. Contact the administrator before retrying.",
            );
          }
        }
        throw error;
      }

      return records.length;
    });

    response.json({ fileId, deletedVersions: deletedCount });
  }),
);

shareRouter.get(
  "/:token",
  asyncRoute(async (request, response) => {
    const token = request.params.token;
    if (typeof token !== "string" || !SHARE_TOKEN_PATTERN.test(token)) {
      throw new HttpError(404, "Share link not found.");
    }

    const share = await shareCollection().findOne({
      tokenHash: hashShareToken(token),
    });
    if (!share) {
      throw new HttpError(404, "Share link not found.");
    }

    const downloadedFile = await withTenantLock(share.tenantId, async () => {
      const currentTime = new Date();
      if (share.expiresAt.getTime() <= currentTime.getTime()) {
        throw new HttpError(410, "This share link has expired.");
      }

      const record = await collection().findOne({
        tenantId: share.tenantId,
        fileId: share.fileId,
        version: share.version,
      });
      if (!record) {
        throw new HttpError(404, "The shared file version is no longer available.");
      }

      const { data, error } = await getStorage().download(record.storagePath);
      if (error || !data) {
        throw new HttpError(502, "The shared file could not be downloaded.");
      }

      const contents = Buffer.from(await data.arrayBuffer());
      const downloadedAt = new Date();
      const update = await shareCollection().updateOne(
        { _id: share._id, expiresAt: { $gt: downloadedAt } },
        {
          $inc: { downloadCount: 1 },
          $set: { lastDownloadedAt: downloadedAt },
        },
      );
      if (update.matchedCount === 0) {
        throw new HttpError(410, "This share link has expired.");
      }

      return { record, contents };
    });

    response.setHeader("Content-Type", downloadedFile.record.contentType);
    response.setHeader("Content-Length", downloadedFile.contents.length);
    response.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(downloadedFile.record.originalName)}`,
    );
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(downloadedFile.contents);
  }),
);

const fileErrorHandler: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    response.status(status).json({
      error:
        status === 413
          ? "File exceeds the 15 MB per-file limit."
          : "Invalid multipart upload.",
    });
    return;
  }

  if (error instanceof UnsupportedFileError) {
    response.status(415).json({ error: error.message });
    return;
  }

  if (error instanceof HttpError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }

  console.error(
    "File operation failed:",
    error instanceof Error ? error.name : "UnknownError",
  );
  response.status(500).json({ error: "File operation failed." });
};

router.use(fileErrorHandler);
shareRouter.use(fileErrorHandler);

export const fileRoutes = router;
export const shareRoutes = shareRouter;
