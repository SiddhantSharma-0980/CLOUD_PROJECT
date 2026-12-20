import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";
import { Router } from "express";
import { ObjectId, type Document } from "mongodb";
import { getDatabase, getMongoClient } from "./database";

const USERS_COLLECTION = "campusdrive_users";
const TENANTS_COLLECTION = "campusdrive_tenants";
const MEMBERSHIPS_COLLECTION = "campusdrive_memberships";
const SESSIONS_COLLECTION = "campusdrive_sessions";
const INVITES_COLLECTION = "campusdrive_invites";
const SESSION_COOKIE_NAME = "campusdrive_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_HASH_BYTES = 64;
const PASSWORD_SALT_BYTES = 16;
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 256;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const TENANT_ID_PATTERN = /^[a-f\d]{24}$/i;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DUMMY_PASSWORD_SALT = Buffer.alloc(PASSWORD_SALT_BYTES, 0);

export type TenantRole = "owner" | "member";

interface UserRecord extends Document {
  _id: ObjectId;
  email: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: Date;
}

interface TenantRecord extends Document {
  _id: ObjectId;
  name: string;
  createdBy: ObjectId;
  createdAt: Date;
}

interface MembershipRecord extends Document {
  _id: ObjectId;
  tenantId: ObjectId;
  userId: ObjectId;
  role: TenantRole;
  createdAt: Date;
}

interface SessionRecord extends Document {
  _id: ObjectId;
  tokenHash: string;
  userId: ObjectId;
  createdAt: Date;
  expiresAt: Date;
}

interface InviteRecord extends Document {
  _id: ObjectId;
  codeHash: string;
  tenantId: ObjectId;
  createdBy: ObjectId;
  role: TenantRole;
  createdAt: Date;
  expiresAt: Date;
  usedAt?: Date;
  usedBy?: ObjectId;
}

type InviteStatus = "pending" | "used" | "expired";

interface TenantMemberSummary {
  userId: string;
  email: string;
  role: TenantRole;
  joinedAt: string;
}

interface TenantInviteSummary {
  id: string;
  status: InviteStatus;
  createdAt: string;
  expiresAt: string;
}

class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

const router = Router();

function users() {
  return getDatabase().collection<UserRecord>(USERS_COLLECTION);
}

function tenants() {
  return getDatabase().collection<TenantRecord>(TENANTS_COLLECTION);
}

function memberships() {
  return getDatabase().collection<MembershipRecord>(MEMBERSHIPS_COLLECTION);
}

function sessions() {
  return getDatabase().collection<SessionRecord>(SESSIONS_COLLECTION);
}

function invites() {
  return getDatabase().collection<InviteRecord>(INVITES_COLLECTION);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isAllowedBrowserOrigin(origin: string): boolean {
  const configuredFrontendOrigins = new Set(
    (process.env.FRONTEND_ORIGIN || "http://localhost:5173")
      .split(",")
      .map((allowedOrigin) => allowedOrigin.trim())
      .filter(Boolean),
  );
  if (configuredFrontendOrigins.has(origin)) {
    return true;
  }
  if (
    process.env.npm_lifecycle_event !== "dev" ||
    process.env.NODE_ENV === "production"
  ) {
    return false;
  }

  try {
    const parsedOrigin = new URL(origin);
    return (
      parsedOrigin.protocol === "http:" &&
      parsedOrigin.hostname === "localhost"
    );
  } catch {
    return false;
  }
}

function derivePasswordHash(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      PASSWORD_HASH_BYTES,
      { N: 16_384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 },
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

function getCookie(request: Request, name: string): string | undefined {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) {
    return undefined;
  }

  const prefix = `${name}=`;
  const cookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  return cookie?.slice(prefix.length);
}

function setSessionCookie(response: Response, token: string): void {
  const sameSite =
    process.env.NODE_ENV === "production" ? "None; Secure" : "Lax";
  const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAgeSeconds}`,
  );
}

function clearSessionCookie(response: Response): void {
  const sameSite =
    process.env.NODE_ENV === "production" ? "None; Secure" : "Lax";
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=0`,
  );
}

async function findSessionUserId(request: Request): Promise<ObjectId | undefined> {
  const token = getCookie(request, SESSION_COOKIE_NAME);
  if (!token || !SESSION_TOKEN_PATTERN.test(token)) {
    return undefined;
  }

  const session = await sessions().findOne({
    tokenHash: hashToken(token),
    expiresAt: { $gt: new Date() },
  });
  if (!session) {
    return undefined;
  }

  const user = await users().findOne(
    { _id: session.userId },
    { projection: { _id: 1 } },
  );
  if (!user) {
    await sessions().deleteOne({ _id: session._id });
    return undefined;
  }

  return session.userId;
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

function getBodyRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AuthError(400, "A valid JSON request body is required.");
  }
  return value as Record<string, unknown>;
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") {
    throw new AuthError(400, "Enter a valid email address.");
  }
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new AuthError(400, "Enter a valid email address.");
  }
  return email;
}

function readPassword(value: unknown, forSignUp: boolean): string {
  if (
    typeof value !== "string" ||
    value.length > PASSWORD_MAX_LENGTH ||
    (forSignUp && value.length < PASSWORD_MIN_LENGTH)
  ) {
    throw new AuthError(
      400,
      forSignUp
        ? `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`
        : "Enter your password.",
    );
  }
  return value;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === 11000
  );
}

async function createAccountSummary(userId: ObjectId) {
  const user = await users().findOne({ _id: userId });
  if (!user) {
    throw new AuthError(401, "Please sign in again.");
  }

  const userMemberships = await memberships().find({ userId }).toArray();
  const tenantIds = userMemberships.map((membership) => membership.tenantId);
  const tenantRecords =
    tenantIds.length === 0
      ? []
      : await tenants().find({ _id: { $in: tenantIds } }).toArray();
  const tenantById = new Map(
    tenantRecords.map((tenant) => [tenant._id.toHexString(), tenant]),
  );

  return {
    user: { id: user._id.toHexString(), email: user.email },
    tenants: userMemberships.flatMap((membership) => {
      const tenant = tenantById.get(membership.tenantId.toHexString());
      return tenant
        ? [{
            id: tenant._id.toHexString(),
            name: tenant.name,
            role: membership.role,
          }]
        : [];
    }),
  };
}

async function createSession(
  response: Response,
  userId: ObjectId,
): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const createdAt = new Date();
  await sessions().insertOne({
    _id: new ObjectId(),
    tokenHash: hashToken(token),
    userId,
    createdAt,
    expiresAt: new Date(createdAt.getTime() + SESSION_TTL_MS),
  });
  setSessionCookie(response, token);
}

export async function initializeAuthStore(): Promise<void> {
  await users().createIndex({ email: 1 }, { unique: true });
  await tenants().createIndex({ createdAt: -1 });
  await memberships().createIndex(
    { tenantId: 1, userId: 1 },
    { unique: true },
  );
  await memberships().createIndex({ userId: 1, createdAt: -1 });
  await sessions().createIndex({ tokenHash: 1 }, { unique: true });
  await sessions().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await invites().createIndex({ codeHash: 1 }, { unique: true });
  await invites().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}

export const requireAuthenticatedUser: RequestHandler = (
  request,
  response,
  next,
) => {
  void findSessionUserId(request)
    .then((userId) => {
      if (!userId) {
        clearSessionCookie(response);
        response.status(401).json({ error: "Please sign in." });
        return;
      }

      response.locals.userId = userId;
      next();
    })
    .catch(next);
};

export const requireTrustedOrigin: RequestHandler = (
  request,
  response,
  next,
) => {
  const origin = request.get("Origin");
  if (!origin || isAllowedBrowserOrigin(origin)) {
    next();
    return;
  }
  response.status(403).json({ error: "This request origin is not allowed." });
};

export function requireTenantMembership(
  allowedRoles: readonly TenantRole[] = ["owner", "member"],
): RequestHandler {
  return (request, response, next) => {
    void (async () => {
      const userId: unknown = response.locals.userId;
      if (!(userId instanceof ObjectId)) {
        response.status(401).json({ error: "Please sign in." });
        return;
      }

      const tenantId = request.get("X-Tenant-Id");
      if (!tenantId || !TENANT_ID_PATTERN.test(tenantId)) {
        response.status(400).json({
          error: "Choose a tenant before accessing its files.",
        });
        return;
      }

      const tenantObjectId = new ObjectId(tenantId);
      const membership = await memberships().findOne({
        tenantId: tenantObjectId,
        userId,
      });
      if (!membership) {
        response.status(403).json({
          error: "You are not a member of the selected tenant.",
        });
        return;
      }

      if (
        (membership.role !== "owner" && membership.role !== "member") ||
        !allowedRoles.includes(membership.role)
      ) {
        response.status(403).json({
          error: "Your tenant role does not allow this action.",
        });
        return;
      }

      response.locals.tenantId = tenantId;
      response.locals.tenantObjectId = tenantObjectId;
      response.locals.role = membership.role;
      next();
    })().catch(next);
  };
}

export function getAuthenticatedUserId(response: Response): ObjectId {
  const userId: unknown = response.locals.userId;
  if (!(userId instanceof ObjectId)) {
    throw new AuthError(401, "Please sign in.");
  }
  return userId;
}

export function getAuthenticatedTenantId(response: Response): string {
  const tenantId: unknown = response.locals.tenantId;
  if (typeof tenantId !== "string") {
    throw new AuthError(400, "Choose a tenant before accessing its files.");
  }
  return tenantId;
}

export function getAuthenticatedTenantObjectId(response: Response): ObjectId {
  const tenantId: unknown = response.locals.tenantObjectId;
  if (!(tenantId instanceof ObjectId)) {
    throw new AuthError(400, "Choose a tenant before accessing its files.");
  }
  return tenantId;
}

router.post(
  "/auth/signup",
  requireTrustedOrigin,
  asyncRoute(async (request, response) => {
    const body = getBodyRecord(request.body);
    const email = normalizeEmail(body.email);
    const password = readPassword(body.password, true);
    const salt = randomBytes(PASSWORD_SALT_BYTES);
    const passwordHash = await derivePasswordHash(password, salt);
    const userId = new ObjectId();

    try {
      await users().insertOne({
        _id: userId,
        email,
        passwordSalt: salt.toString("base64url"),
        passwordHash: passwordHash.toString("base64url"),
        createdAt: new Date(),
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AuthError(409, "An account with this email already exists.");
      }
      throw error;
    }

    await createSession(response, userId);
    response.status(201).json(await createAccountSummary(userId));
  }),
);

router.post(
  "/auth/signin",
  requireTrustedOrigin,
  asyncRoute(async (request, response) => {
    const body = getBodyRecord(request.body);
    const email = normalizeEmail(body.email);
    const password = readPassword(body.password, false);
    const user = await users().findOne({ email });

    if (!user) {
      await derivePasswordHash(password, DUMMY_PASSWORD_SALT);
      throw new AuthError(401, "Email or password is incorrect.");
    }

    const salt = Buffer.from(user.passwordSalt, "base64url");
    const expectedHash = Buffer.from(user.passwordHash, "base64url");
    const providedHash = await derivePasswordHash(password, salt);
    if (
      expectedHash.length !== providedHash.length ||
      !timingSafeEqual(expectedHash, providedHash)
    ) {
      throw new AuthError(401, "Email or password is incorrect.");
    }

    await createSession(response, user._id);
    response.json(await createAccountSummary(user._id));
  }),
);

router.post(
  "/auth/signout",
  requireTrustedOrigin,
  asyncRoute(async (request, response) => {
    const token = getCookie(request, SESSION_COOKIE_NAME);
    if (token && SESSION_TOKEN_PATTERN.test(token)) {
      await sessions().deleteOne({ tokenHash: hashToken(token) });
    }
    clearSessionCookie(response);
    response.json({ status: "ok" });
  }),
);

router.get(
  "/auth/me",
  asyncRoute(async (request, response) => {
    const userId = await findSessionUserId(request);
    if (!userId) {
      clearSessionCookie(response);
      throw new AuthError(401, "Please sign in.");
    }
    response.json(await createAccountSummary(userId));
  }),
);

router.post(
  "/tenants",
  requireTrustedOrigin,
  requireAuthenticatedUser,
  asyncRoute(async (request, response) => {
    const body = getBodyRecord(request.body);
    if (typeof body.name !== "string") {
      throw new AuthError(400, "Enter a tenant name.");
    }
    const name = body.name.trim();
    if (name.length < 2 || name.length > 80) {
      throw new AuthError(400, "Tenant name must be between 2 and 80 characters.");
    }

    const userId = getAuthenticatedUserId(response);
    const createdAt = new Date();
    const tenant: TenantRecord = {
      _id: new ObjectId(),
      name,
      createdBy: userId,
      createdAt,
    };
    const membership: MembershipRecord = {
      _id: new ObjectId(),
      tenantId: tenant._id,
      userId,
      role: "owner",
      createdAt,
    };
    const session = getMongoClient().startSession();

    try {
      await session.withTransaction(async () => {
        await tenants().insertOne(tenant, { session });
        await memberships().insertOne(membership, { session });
      });
    } finally {
      await session.endSession();
    }

    response.status(201).json({
      tenant: { id: tenant._id.toHexString(), name, role: "owner" },
    });
  }),
);

router.post(
  "/tenants/invites",
  requireTrustedOrigin,
  requireAuthenticatedUser,
  requireTenantMembership(["owner"]),
  asyncRoute(async (_request, response) => {
    const tenantId = getAuthenticatedTenantObjectId(response);
    const createdBy = getAuthenticatedUserId(response);
    const code = randomBytes(24).toString("base64url");
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + INVITE_TTL_MS);

    await invites().insertOne({
      _id: new ObjectId(),
      codeHash: hashToken(code),
      tenantId,
      createdBy,
      role: "member",
      createdAt,
      expiresAt,
    });

    response.status(201).json({ code, expiresAt });
  }),
);

router.get(
  "/tenants/members",
  requireTrustedOrigin,
  requireAuthenticatedUser,
  requireTenantMembership(["owner"]),
  asyncRoute(async (_request, response) => {
    const tenantId = getAuthenticatedTenantObjectId(response);
    const tenantMemberships = await memberships()
      .find({ tenantId })
      .sort({ createdAt: 1 })
      .toArray();
    const memberUserIds = tenantMemberships.map(
      (membership) => membership.userId,
    );
    const memberRecords =
      memberUserIds.length === 0
        ? []
        : await users()
            .find(
              { _id: { $in: memberUserIds } },
              { projection: { _id: 1, email: 1 } },
            )
            .toArray();
    const memberById = new Map(
      memberRecords.map((member) => [member._id.toHexString(), member]),
    );
    const members: TenantMemberSummary[] = tenantMemberships.map(
      (membership) => {
        const member = memberById.get(membership.userId.toHexString());
        if (!member) {
          throw new AuthError(
            500,
            "A tenant membership references a missing user account.",
          );
        }
        return {
          userId: member._id.toHexString(),
          email: member.email,
          role: membership.role,
          joinedAt: membership.createdAt.toISOString(),
        };
      },
    );

    const now = new Date();
    const tenantInvites = await invites()
      .find({ tenantId })
      .sort({ createdAt: -1 })
      .toArray();
    const inviteSummaries: TenantInviteSummary[] = tenantInvites.map(
      (invite) => ({
        id: invite._id.toHexString(),
        status: invite.usedAt
          ? "used"
          : invite.expiresAt.getTime() <= now.getTime()
            ? "expired"
            : "pending",
        createdAt: invite.createdAt.toISOString(),
        expiresAt: invite.expiresAt.toISOString(),
      }),
    );

    response.json({ members, invites: inviteSummaries });
  }),
);

router.post(
  "/auth/join",
  requireTrustedOrigin,
  requireAuthenticatedUser,
  asyncRoute(async (request, response) => {
    const body = getBodyRecord(request.body);
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!INVITE_CODE_PATTERN.test(code)) {
      throw new AuthError(400, "Enter a valid invite code.");
    }

    const userId = getAuthenticatedUserId(response);
    const codeHash = hashToken(code);
    const session = getMongoClient().startSession();
    let joinedTenantId: ObjectId | undefined;

    try {
      await session.withTransaction(async () => {
        const now = new Date();
        const invite = await invites().findOne(
          {
            codeHash,
            expiresAt: { $gt: now },
            usedAt: { $exists: false },
          },
          { session },
        );
        if (!invite) {
          throw new AuthError(400, "This invite code is invalid, expired, or used.");
        }
        joinedTenantId = invite.tenantId;

        const existingMembership = await memberships().findOne(
          { tenantId: invite.tenantId, userId },
          { session },
        );
        if (existingMembership) {
          throw new AuthError(409, "You are already a member of this tenant.");
        }

        const consumedInvite = await invites().updateOne(
          {
            _id: invite._id,
            expiresAt: { $gt: now },
            usedAt: { $exists: false },
          },
          { $set: { usedAt: now, usedBy: userId } },
          { session },
        );
        if (consumedInvite.modifiedCount !== 1) {
          throw new AuthError(400, "This invite code is invalid, expired, or used.");
        }

        await memberships().insertOne(
          {
            _id: new ObjectId(),
            tenantId: invite.tenantId,
            userId,
            role: invite.role,
            createdAt: now,
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }

    if (!joinedTenantId) {
      throw new AuthError(500, "Could not resolve the joined tenant.");
    }

    response.status(201).json({
      ...(await createAccountSummary(userId)),
      joinedTenantId: joinedTenantId.toHexString(),
    });
  }),
);

const authErrorHandler: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof AuthError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }

  console.error(
    "Authentication operation failed:",
    error instanceof Error ? error.name : "UnknownError",
  );
  response.status(500).json({ error: "Authentication operation failed." });
};

router.use(authErrorHandler);

export const authRoutes = router;
