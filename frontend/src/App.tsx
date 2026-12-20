import { useEffect, useState, type FormEvent } from "react";

type ApiStatus = "checking" | "connected" | "disconnected";
type Feedback = { kind: "success" | "error"; message: string };
type TenantRole = "owner" | "member";
type InviteStatus = "pending" | "used" | "expired";

interface TenantSummary {
  id: string;
  name: string;
  role: TenantRole;
}

interface AccountSummary {
  user: { id: string; email: string };
  tenants: TenantSummary[];
}

interface JoinedAccountSummary extends AccountSummary {
  joinedTenantId: string;
}

interface TenantMember {
  userId: string;
  email: string;
  role: TenantRole;
  joinedAt: string;
}

interface TenantInvite {
  id: string;
  status: InviteStatus;
  createdAt: string;
  expiresAt: string;
}

interface TenantMembershipSummary {
  members: TenantMember[];
  invites: TenantInvite[];
}

interface FileVersion {
  fileId: string;
  version: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

interface UploadedFile extends FileVersion {
  versionCount: number;
}

interface ShareLink {
  token: string;
  version: number;
  expiresAt: string;
}

const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
const apiBaseUrl = (
  configuredApiBaseUrl ||
  (import.meta.env.DEV ? "http://localhost:3000" : "/api")
).replace(/\/+$/, "");
const maxFileSize = 15 * 1024 * 1024;
const allowedFileName = /\.(pdf|png|jpe?g|docx)$/i;

function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...options, credentials: "include" });
}

function getTenantHeaders(tenantId: string): Record<string, string> {
  return { "X-Tenant-Id": tenantId };
}

function getShareUrl(token: string): string {
  return new URL(
    `${apiBaseUrl}/shares/${token}`,
    window.location.origin,
  ).toString();
}

function isTenantSummary(value: unknown): value is TenantSummary {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "role" in value &&
    (value.role === "owner" || value.role === "member")
  );
}

function isAccountSummary(value: unknown): value is AccountSummary {
  return (
    typeof value === "object" &&
    value !== null &&
    "user" in value &&
    typeof value.user === "object" &&
    value.user !== null &&
    "id" in value.user &&
    typeof value.user.id === "string" &&
    "email" in value.user &&
    typeof value.user.email === "string" &&
    "tenants" in value &&
    Array.isArray(value.tenants) &&
    value.tenants.every(isTenantSummary)
  );
}

function isCreatedTenantResponse(
  value: unknown,
): value is { tenant: { id: string; name: string; role: "owner" } } {
  return (
    typeof value === "object" &&
    value !== null &&
    "tenant" in value &&
    typeof value.tenant === "object" &&
    value.tenant !== null &&
    "id" in value.tenant &&
    typeof value.tenant.id === "string" &&
    "name" in value.tenant &&
    typeof value.tenant.name === "string" &&
    "role" in value.tenant &&
    value.tenant.role === "owner"
  );
}

function isJoinedAccountSummary(
  value: unknown,
): value is JoinedAccountSummary {
  return (
    isAccountSummary(value) &&
    "joinedTenantId" in value &&
    typeof value.joinedTenantId === "string" &&
    value.tenants.some((tenant) => tenant.id === value.joinedTenantId)
  );
}

function isInviteResponse(
  value: unknown,
): value is { code: string; expiresAt: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    /^[A-Za-z0-9_-]{32}$/.test(value.code) &&
    "expiresAt" in value &&
    typeof value.expiresAt === "string" &&
    !Number.isNaN(Date.parse(value.expiresAt))
  );
}

function isTenantMembershipSummary(
  value: unknown,
): value is TenantMembershipSummary {
  if (
    typeof value !== "object" ||
    value === null ||
    !("members" in value) ||
    !Array.isArray(value.members) ||
    !("invites" in value) ||
    !Array.isArray(value.invites)
  ) {
    return false;
  }

  return (
    value.members.every(
      (member) =>
        typeof member === "object" &&
        member !== null &&
        "userId" in member &&
        typeof member.userId === "string" &&
        "email" in member &&
        typeof member.email === "string" &&
        "role" in member &&
        (member.role === "owner" || member.role === "member") &&
        "joinedAt" in member &&
        typeof member.joinedAt === "string" &&
        !Number.isNaN(Date.parse(member.joinedAt)),
    ) &&
    value.invites.every(
      (invite) =>
        typeof invite === "object" &&
        invite !== null &&
        "id" in invite &&
        typeof invite.id === "string" &&
        "status" in invite &&
        (invite.status === "pending" ||
          invite.status === "used" ||
          invite.status === "expired") &&
        "createdAt" in invite &&
        typeof invite.createdAt === "string" &&
        !Number.isNaN(Date.parse(invite.createdAt)) &&
        "expiresAt" in invite &&
        typeof invite.expiresAt === "string" &&
        !Number.isNaN(Date.parse(invite.expiresAt)),
    )
  );
}

function isUploadedFile(value: unknown): value is UploadedFile {
  return (
    isFileVersion(value) &&
    "versionCount" in value &&
    typeof value.versionCount === "number"
  );
}

function isFileVersion(value: unknown): value is FileVersion {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  return (
    "fileId" in value &&
    typeof value.fileId === "string" &&
    "version" in value &&
    typeof value.version === "number" &&
    "fileName" in value &&
    typeof value.fileName === "string" &&
    "contentType" in value &&
    typeof value.contentType === "string" &&
    "sizeBytes" in value &&
    typeof value.sizeBytes === "number" &&
    "createdAt" in value &&
    typeof value.createdAt === "string"
  );
}

function isFileList(value: unknown): value is { files: UploadedFile[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "files" in value &&
    Array.isArray(value.files) &&
    value.files.every(isUploadedFile)
  );
}

function isVersionsResponse(
  value: unknown,
  expectedFileId: string,
): value is { fileId: string; versions: FileVersion[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "fileId" in value &&
    value.fileId === expectedFileId &&
    "versions" in value &&
    Array.isArray(value.versions) &&
    value.versions.every(isFileVersion)
  );
}

function isShareResponse(value: unknown): value is ShareLink {
  return (
    typeof value === "object" &&
    value !== null &&
    "token" in value &&
    typeof value.token === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(value.token) &&
    "version" in value &&
    typeof value.version === "number" &&
    "expiresAt" in value &&
    typeof value.expiresAt === "string" &&
    !Number.isNaN(Date.parse(value.expiresAt))
  );
}

async function getResponseError(response: Response): Promise<string> {
  const responseText = await response.text();

  try {
    const body: unknown = JSON.parse(responseText);
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
    ) {
      return body.error;
    }
  } catch {
    return `The request failed with status ${response.status}.`;
  }

  return `The request failed with status ${response.status}.`;
}

async function fetchUploadedFiles(
  tenantId: string,
  signal?: AbortSignal,
): Promise<UploadedFile[]> {
  const response = await apiFetch(`${apiBaseUrl}/files`, {
    headers: getTenantHeaders(tenantId),
    signal,
  });

  if (!response.ok) {
    throw new Error(await getResponseError(response));
  }

  const body: unknown = await response.json();
  if (!isFileList(body)) {
    throw new Error("The backend returned an unexpected file list.");
  }

  return body.files;
}

async function fetchTenantMembership(
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantMembershipSummary> {
  const response = await apiFetch(`${apiBaseUrl}/tenants/members`, {
    headers: getTenantHeaders(tenantId),
    signal,
  });

  if (!response.ok) {
    throw new Error(await getResponseError(response));
  }

  const body: unknown = await response.json();
  if (!isTenantMembershipSummary(body)) {
    throw new Error("The backend returned an unexpected tenant membership list.");
  }

  return body;
}

async function fetchFileVersions(
  fileId: string,
  tenantId: string,
): Promise<FileVersion[]> {
  const response = await apiFetch(
    `${apiBaseUrl}/files/${encodeURIComponent(fileId)}`,
    { headers: getTenantHeaders(tenantId) },
  );

  if (!response.ok) {
    throw new Error(await getResponseError(response));
  }

  const body: unknown = await response.json();
  if (!isVersionsResponse(body, fileId)) {
    throw new Error("The backend returned an unexpected version history.");
  }

  return body.versions;
}

function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }

  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }

  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(dateString: string): string {
  const date = new Date(dateString);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function App() {
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authFeedback, setAuthFeedback] = useState<Feedback | null>(null);
  const [tenantName, setTenantName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [tenantBusy, setTenantBusy] = useState(false);
  const [tenantFeedback, setTenantFeedback] = useState<Feedback | null>(null);
  const [tenantManagementOpen, setTenantManagementOpen] = useState(false);
  const [inviteInfo, setInviteInfo] = useState<
    { code: string; expiresAt: string; tenantId: string } | null
  >(null);
  const [tenantMembership, setTenantMembership] = useState<{
    tenantId: string;
    members: TenantMember[];
    invites: TenantInvite[];
  } | null>(null);
  const [tenantMembershipError, setTenantMembershipError] = useState<
    string | null
  >(null);
  const [tenantMembershipLoading, setTenantMembershipLoading] =
    useState(false);
  const [tenantMembershipRefreshKey, setTenantMembershipRefreshKey] =
    useState(0);
  const [selectedTenantId, setSelectedTenantId] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [filesTenantId, setFilesTenantId] = useState("");
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<Feedback | null>(null);
  const [fileFeedback, setFileFeedback] = useState<Feedback | null>(null);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null);
  const [versionsByFile, setVersionsByFile] = useState<
    Record<string, FileVersion[]>
  >({});
  const [loadingVersionsFileId, setLoadingVersionsFileId] = useState<
    string | null
  >(null);
  const [shareLinks, setShareLinks] = useState<Record<string, ShareLink>>({});
  const [sharingFileId, setSharingFileId] = useState<string | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    async function initializeApp() {
      try {
        const response = await apiFetch(`${apiBaseUrl}/health`, {
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error("The backend health check failed.");
        }

        const health: unknown = await response.json();
        const isHealthy =
          typeof health === "object" &&
          health !== null &&
          "status" in health &&
          health.status === "ok";

        if (!isHealthy) {
          throw new Error("The backend health check returned an unexpected response.");
        }

        setApiStatus("connected");
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return;
        }

        setApiStatus("disconnected");
        setAuthFeedback({
          kind: "error",
          message:
            "Could not reach the API. Make sure the backend URL is correct and the API is running.",
        });
        setIsAuthLoading(false);
        return;
      }

      try {
        const response = await apiFetch(`${apiBaseUrl}/auth/me`, {
          signal: controller.signal,
        });
        if (response.status === 401) {
          setAccount(null);
          return;
        }
        if (!response.ok) {
          throw new Error(await getResponseError(response));
        }

        const body: unknown = await response.json();
        if (!isAccountSummary(body)) {
          throw new Error("The backend returned an unexpected account profile.");
        }
        setAccount(body);
        setSelectedTenantId(body.tenants[0]?.id ?? "");
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return;
        }
        setAuthFeedback({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Could not load your account.",
        });
      } finally {
        setIsAuthLoading(false);
      }
    }

    void initializeApp();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!account || !selectedTenantId || apiStatus !== "connected") {
      setFiles([]);
      setFilesTenantId("");
      setIsLoadingFiles(false);
      return;
    }

    const controller = new AbortController();
    setFiles([]);
    setFilesTenantId("");
    setIsLoadingFiles(true);
    setFileFeedback(null);

    async function loadFiles() {
      try {
        setFiles(await fetchUploadedFiles(selectedTenantId, controller.signal));
        setFilesTenantId(selectedTenantId);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return;
        }
        setFileFeedback({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Could not load your files.",
        });
      } finally {
        setIsLoadingFiles(false);
      }
    }

    void loadFiles();
    return () => controller.abort();
  }, [account?.user.id, apiStatus, selectedTenantId]);

  useEffect(() => {
    const selectedTenant = account?.tenants.find(
      (tenant) => tenant.id === selectedTenantId,
    );
    if (
      !account ||
      selectedTenant?.role !== "owner" ||
      !tenantManagementOpen ||
      apiStatus !== "connected"
    ) {
      setTenantMembershipLoading(false);
      setTenantMembershipError(null);
      setTenantMembership(null);
      return;
    }

    const controller = new AbortController();
    let requestInFlight = false;

    async function refreshTenantMembership() {
      if (requestInFlight) {
        return;
      }
      requestInFlight = true;
      setTenantMembershipLoading(true);
      try {
        const summary = await fetchTenantMembership(
          selectedTenantId,
          controller.signal,
        );
        setTenantMembership({
          tenantId: selectedTenantId,
          ...summary,
        });
        setTenantMembershipError(null);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return;
        }
        setTenantMembershipError(
          error instanceof Error
            ? error.message
            : "Could not load tenant membership.",
        );
      } finally {
        requestInFlight = false;
        if (!controller.signal.aborted) {
          setTenantMembershipLoading(false);
        }
      }
    }

    void refreshTenantMembership();
    const refreshTimer = window.setInterval(
      () => void refreshTenantMembership(),
      10000,
    );
    return () => {
      controller.abort();
      window.clearInterval(refreshTimer);
    };
  }, [
    account?.tenants,
    account?.user.id,
    apiStatus,
    selectedTenantId,
    tenantManagementOpen,
    tenantMembershipRefreshKey,
  ]);

  function applyAccountSummary(summary: AccountSummary) {
    setAccount(summary);
    setSelectedTenantId((currentTenantId) =>
      summary.tenants.some((tenant) => tenant.id === currentTenantId)
        ? currentTenantId
        : summary.tenants[0]?.id ?? "",
    );
    setAuthFeedback(null);
  }

  async function reloadAccount(): Promise<AccountSummary> {
    const response = await apiFetch(`${apiBaseUrl}/auth/me`);
    if (!response.ok) {
      throw new Error(await getResponseError(response));
    }

    const body: unknown = await response.json();
    if (!isAccountSummary(body)) {
      throw new Error("The backend returned an unexpected account profile.");
    }
    applyAccountSummary(body);
    return body;
  }

  async function refreshFileList() {
    if (!selectedTenantId) {
      setFiles([]);
      setFilesTenantId("");
      return;
    }
    setIsLoadingFiles(true);
    try {
      setFiles(await fetchUploadedFiles(selectedTenantId));
      setFilesTenantId(selectedTenantId);
      setFileFeedback(null);
    } catch (error) {
      setFileFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not refresh your files.",
      });
    } finally {
      setIsLoadingFiles(false);
    }
  }

  async function handleAuthSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthFeedback(null);
    setAuthBusy(true);

    try {
      const response = await apiFetch(`${apiBaseUrl}/auth/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail, password: authPassword }),
      });
      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      const body: unknown = await response.json();
      if (!isAccountSummary(body)) {
        throw new Error("The backend returned an unexpected account profile.");
      }

      applyAccountSummary(body);
      setAuthEmail("");
      setAuthPassword("");
    } catch (error) {
      setAuthFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not sign in.",
      });
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    setAuthFeedback(null);
    setAuthBusy(true);
    try {
      const response = await apiFetch(`${apiBaseUrl}/auth/signout`, {
        method: "POST",
      });
      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      setAccount(null);
      setSelectedTenantId("");
      setFiles([]);
      setVersionsByFile({});
      setShareLinks({});
      setInviteInfo(null);
    } catch (error) {
      setAuthFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not sign out.",
      });
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleCreateTenant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTenantFeedback(null);
    setTenantBusy(true);
    try {
      const response = await apiFetch(`${apiBaseUrl}/tenants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: tenantName }),
      });
      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      const body: unknown = await response.json();
      if (!isCreatedTenantResponse(body)) {
        throw new Error("The backend returned an unexpected tenant.");
      }

      setTenantName("");
      await reloadAccount();
      setSelectedTenantId(body.tenant.id);
      setTenantManagementOpen(false);
      setTenantFeedback({ kind: "success", message: "Tenant created." });
    } catch (error) {
      setTenantFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not create tenant.",
      });
    } finally {
      setTenantBusy(false);
    }
  }

  async function handleJoinTenant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTenantFeedback(null);
    setTenantBusy(true);
    try {
      const response = await apiFetch(`${apiBaseUrl}/auth/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: joinCode }),
      });
      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      const body: unknown = await response.json();
      if (!isJoinedAccountSummary(body)) {
        throw new Error("The backend returned an unexpected account profile.");
      }
      setJoinCode("");
      applyAccountSummary(body);
      setSelectedTenantId(body.joinedTenantId);
      setTenantFeedback({ kind: "success", message: "You joined the tenant." });
    } catch (error) {
      setTenantFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not join tenant.",
      });
    } finally {
      setTenantBusy(false);
    }
  }

  async function handleCreateInvite() {
    if (!selectedTenantId) {
      return;
    }
    setTenantFeedback(null);
    setTenantBusy(true);
    try {
      const response = await apiFetch(`${apiBaseUrl}/tenants/invites`, {
        method: "POST",
        headers: getTenantHeaders(selectedTenantId),
      });
      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      const body: unknown = await response.json();
      if (!isInviteResponse(body)) {
        throw new Error("The backend returned an unexpected invite code.");
      }
      setInviteInfo({ ...body, tenantId: selectedTenantId });
      setTenantMembershipRefreshKey((key) => key + 1);
    } catch (error) {
      setTenantFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not create invite.",
      });
    } finally {
      setTenantBusy(false);
    }
  }

  async function handleCopyInviteCode() {
    if (!inviteInfo) {
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteInfo.code);
      setTenantFeedback({ kind: "success", message: "Invite code copied." });
    } catch {
      setTenantFeedback({
        kind: "error",
        message: "Could not copy the code. Select it and copy it manually.",
      });
    }
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setUploadFeedback(null);

    if (!selectedTenantId) {
      setUploadFeedback({
        kind: "error",
        message: "Choose a tenant before uploading files.",
      });
      return;
    }

    if (!selectedFile) {
      setUploadFeedback({
        kind: "error",
        message: "Choose a file before uploading.",
      });
      return;
    }

    if (!allowedFileName.test(selectedFile.name)) {
      setUploadFeedback({
        kind: "error",
        message: "Choose a PDF, PNG, JPG, or DOCX file.",
      });
      return;
    }

    if (selectedFile.size > maxFileSize) {
      setUploadFeedback({
        kind: "error",
        message: "The file must be 15 MB or smaller.",
      });
      return;
    }

    setIsUploading(true);
    const formData = new FormData();
    formData.append("file", selectedFile);

    try {
      const response = await apiFetch(`${apiBaseUrl}/files`, {
        method: "POST",
        headers: getTenantHeaders(selectedTenantId),
        body: formData,
      });

      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      setUploadFeedback({
        kind: "success",
        message: `${selectedFile.name} uploaded successfully.`,
      });
      setSelectedFile(null);
      setFileInputKey((key) => key + 1);
      setVersionsByFile({});
      setExpandedFileId(null);
      await refreshFileList();
    } catch (error) {
      setUploadFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "The file could not be uploaded.",
      });
    } finally {
      setIsUploading(false);
    }
  }

  async function handleDownload(file: FileVersion, version?: number) {
    if (!selectedTenantId) {
      return;
    }
    setFileFeedback(null);
    setBusyFileId(file.fileId);

    try {
      const versionQuery = version === undefined ? "" : `?version=${version}`;
      const response = await apiFetch(
        `${apiBaseUrl}/files/${encodeURIComponent(file.fileId)}/download${versionQuery}`,
        { headers: getTenantHeaders(selectedTenantId) },
      );

      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      const downloadUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = file.fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    } catch (error) {
      setFileFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "The file could not be downloaded.",
      });
    } finally {
      setBusyFileId(null);
    }
  }

  async function handleToggleVersions(file: UploadedFile) {
    if (!selectedTenantId) {
      return;
    }
    if (expandedFileId === file.fileId) {
      setExpandedFileId(null);
      return;
    }

    setExpandedFileId(file.fileId);
    setFileFeedback(null);

    if (Object.prototype.hasOwnProperty.call(versionsByFile, file.fileId)) {
      return;
    }

    setLoadingVersionsFileId(file.fileId);
    try {
      const versions = await fetchFileVersions(file.fileId, selectedTenantId);
      setVersionsByFile((currentVersions) => ({
        ...currentVersions,
        [file.fileId]: versions,
      }));
    } catch (error) {
      setFileFeedback({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not load this file's version history.",
      });
    } finally {
      setLoadingVersionsFileId(null);
    }
  }

  async function handleCreateShare(file: UploadedFile) {
    if (!selectedTenantId) {
      return;
    }
    setFileFeedback(null);
    setSharingFileId(file.fileId);

    try {
      const response = await apiFetch(
        `${apiBaseUrl}/files/${encodeURIComponent(file.fileId)}/share`,
        {
          method: "POST",
          headers: getTenantHeaders(selectedTenantId),
        },
      );

      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      const body: unknown = await response.json();
      if (!isShareResponse(body)) {
        throw new Error("The backend returned an unexpected share link.");
      }

      setShareLinks((currentLinks) => ({
        ...currentLinks,
        [file.fileId]: body,
      }));
      setFileFeedback({
        kind: "success",
        message: `Share link created for version ${body.version}; it expires at ${formatDate(body.expiresAt)}.`,
      });
    } catch (error) {
      setFileFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not create a share link.",
      });
    } finally {
      setSharingFileId(null);
    }
  }

  async function handleCopyShare(fileId: string) {
    const share = shareLinks[fileId];
    if (!share) {
      return;
    }

    const shareUrl = getShareUrl(share.token);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setFileFeedback({ kind: "success", message: "Share link copied." });
    } catch {
      setFileFeedback({
        kind: "error",
        message: "Could not copy the link. Select the URL and copy it manually.",
      });
    }
  }

  async function handleDelete(file: UploadedFile) {
    if (!selectedTenantId) {
      return;
    }
    const selectedTenant = account?.tenants.find(
      (tenant) => tenant.id === selectedTenantId,
    );
    if (selectedTenant?.role !== "owner") {
      setFileFeedback({
        kind: "error",
        message: "Only a tenant owner can delete files.",
      });
      return;
    }
    if (!window.confirm(`Delete "${file.fileName}" and all its versions?`)) {
      return;
    }

    setFileFeedback(null);
    setBusyFileId(file.fileId);

    try {
      const response = await apiFetch(
        `${apiBaseUrl}/files/${encodeURIComponent(file.fileId)}`,
        {
          method: "DELETE",
          headers: getTenantHeaders(selectedTenantId),
        },
      );

      if (!response.ok) {
        throw new Error(await getResponseError(response));
      }

      setFiles((currentFiles) =>
        currentFiles.filter((currentFile) => currentFile.fileId !== file.fileId),
      );
      setVersionsByFile((currentVersions) => {
        const remainingVersions = { ...currentVersions };
        delete remainingVersions[file.fileId];
        return remainingVersions;
      });
      setExpandedFileId((currentFileId) =>
        currentFileId === file.fileId ? null : currentFileId,
      );
      setShareLinks((currentLinks) => {
        const remainingLinks = { ...currentLinks };
        delete remainingLinks[file.fileId];
        return remainingLinks;
      });
      setFileFeedback({
        kind: "success",
        message: `${file.fileName} and its versions were deleted.`,
      });
    } catch (error) {
      setFileFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "The file could not be deleted.",
      });
    } finally {
      setBusyFileId(null);
    }
  }

  const selectedTenant = account?.tenants.find(
    (tenant) => tenant.id === selectedTenantId,
  );
  const visibleTenantMembership =
    tenantMembership?.tenantId === selectedTenantId ? tenantMembership : null;
  const connectionMessage = {
    checking: "Checking API connection...",
    connected: "API connected",
    disconnected: "API not connected. Check that the backend is running.",
  }[apiStatus];

  return (
    <main className="page-shell">
      <header className="top-bar">
        <a className="brand" href="/" aria-label="CampusDrive home">
          <span className="brand-mark" aria-hidden="true">
            C
          </span>
          CampusDrive
        </a>
        <div className="top-bar-actions">
          {account && (
            <>
              <span className="signed-in-email">{account.user.email}</span>
              <button
                className="sign-out-button"
                type="button"
                disabled={authBusy}
                onClick={() => void handleSignOut()}
              >
                Sign out
              </button>
            </>
          )}
          <span className={`connection connection-${apiStatus}`} role="status">
            <span className="connection-dot" aria-hidden="true" />
            {connectionMessage}
          </span>
        </div>
      </header>

      <section className="welcome-card" aria-labelledby="welcome-heading">
        <div className="eyebrow">
          <span className="eyebrow-line" />
          YOUR CAMPUS, IN ONE PLACE
        </div>
        <h1 id="welcome-heading">
          Welcome to
          <br />
          <span>CampusDrive.</span>
        </h1>
        <p className="intro">
          A simpler home for the files, notes, and resources that help campus
          life run smoothly.
        </p>

        {authFeedback && (
          <p className={`feedback feedback-${authFeedback.kind}`} role="status">
            {authFeedback.message}
          </p>
        )}

        {isAuthLoading ? (
          <p className="empty-files">Checking your account...</p>
        ) : !account ? (
          <section className="account-panel" aria-labelledby="account-heading">
            <span className="section-kicker">YOUR CAMPUSDRIVE ACCOUNT</span>
            <h2 id="account-heading">
              {authMode === "signin" ? "Sign in" : "Create your account"}
            </h2>
            <p className="panel-description">
              Sign in to open your private campus workspaces.
            </p>
            <div className="auth-mode-buttons">
              <button
                className={authMode === "signin" ? "mode-active" : ""}
                type="button"
                onClick={() => {
                  setAuthMode("signin");
                  setAuthFeedback(null);
                }}
              >
                Sign in
              </button>
              <button
                className={authMode === "signup" ? "mode-active" : ""}
                type="button"
                onClick={() => {
                  setAuthMode("signup");
                  setAuthFeedback(null);
                }}
              >
                Sign up
              </button>
            </div>
            <form className="account-form" onSubmit={handleAuthSubmit}>
              <label>
                Email
                <input
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={authEmail}
                  onChange={(event) => setAuthEmail(event.currentTarget.value)}
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  autoComplete={
                    authMode === "signup" ? "new-password" : "current-password"
                  }
                  required
                  minLength={authMode === "signup" ? 12 : undefined}
                  maxLength={256}
                  value={authPassword}
                  onChange={(event) =>
                    setAuthPassword(event.currentTarget.value)
                  }
                />
              </label>
              {authMode === "signup" && (
                <p className="form-note">
                  Use at least 12 characters. Passwords are securely hashed.
                </p>
              )}
              <button
                className="upload-button"
                type="submit"
                disabled={authBusy || apiStatus !== "connected"}
              >
                {authBusy
                  ? "Please wait..."
                  : authMode === "signin"
                    ? "Sign in"
                    : "Create account"}
              </button>
            </form>
          </section>
        ) : (
          <>
            <section className="tenant-panel" aria-label="Tenant workspace">
              <div className="tenant-toolbar">
                {account.tenants.length > 0 ? (
                  <label>
                    Current tenant
                    <select
                      value={selectedTenantId}
                      onChange={(event) => {
                        setSelectedTenantId(event.currentTarget.value);
                        setInviteInfo(null);
                        setTenantFeedback(null);
                        setUploadFeedback(null);
                        setSelectedFile(null);
                      }}
                    >
                      {account.tenants.map((tenant) => (
                        <option key={tenant.id} value={tenant.id}>
                          {tenant.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p className="tenant-empty">
                    Create a tenant or join one with an invite code to get started.
                  </p>
                )}
                {selectedTenant && (
                  <span className="role-badge">
                    {selectedTenant.role.toUpperCase()}
                  </span>
                )}
              </div>

              <details
                className="tenant-management"
                open={account.tenants.length === 0 || tenantManagementOpen}
                onToggle={(event) =>
                  setTenantManagementOpen(event.currentTarget.open)
                }
              >
                <summary>Tenant setup, invite codes, and membership</summary>
                <div className="tenant-management-grid">
                  <form
                    className="tenant-form"
                    onSubmit={handleCreateTenant}
                  >
                    <h3>Create a tenant</h3>
                    <label>
                      Tenant name
                      <input
                        required
                        minLength={2}
                        maxLength={80}
                        value={tenantName}
                        onChange={(event) =>
                          setTenantName(event.currentTarget.value)
                        }
                        placeholder="e.g. Biology Study Group"
                      />
                    </label>
                    <button
                      className="secondary-button"
                      type="submit"
                      disabled={tenantBusy || apiStatus !== "connected"}
                    >
                      Create tenant
                    </button>
                  </form>

                  <form className="tenant-form" onSubmit={handleJoinTenant}>
                    <h3>Join a tenant</h3>
                    <label>
                      Invite code
                      <input
                        required
                        maxLength={32}
                        value={joinCode}
                        onChange={(event) =>
                          setJoinCode(event.currentTarget.value.trim())
                        }
                        placeholder="Paste an invite code"
                      />
                    </label>
                    <button
                      className="secondary-button"
                      type="submit"
                      disabled={tenantBusy || apiStatus !== "connected"}
                    >
                      Join tenant
                    </button>
                  </form>

                  {selectedTenant?.role === "owner" && (
                    <div className="tenant-form">
                      <h3>Invite a member</h3>
                      <p className="form-note">
                        Invite codes work once and expire after 7 days.
                      </p>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={tenantBusy}
                        onClick={() => void handleCreateInvite()}
                      >
                        Create invite code
                      </button>
                      {inviteInfo?.tenantId === selectedTenantId && (
                        <div className="invite-code-panel">
                          <label>
                            Invite code · expires{" "}
                            {formatDate(inviteInfo.expiresAt)}
                            <input
                              readOnly
                              value={inviteInfo.code}
                              onFocus={(event) =>
                                event.currentTarget.select()
                              }
                            />
                          </label>
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => void handleCopyInviteCode()}
                          >
                            Copy code
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {selectedTenant?.role === "owner" && (
                    <section
                      className="tenant-form tenant-membership-panel"
                      aria-label="Tenant members and invites"
                    >
                      <div className="tenant-membership-heading">
                        <h3>Members and invites</h3>
                        <button
                          className="text-button"
                          type="button"
                          disabled={tenantMembershipLoading}
                          onClick={() =>
                            setTenantMembershipRefreshKey((key) => key + 1)
                          }
                        >
                          {tenantMembershipLoading ? "Refreshing…" : "Refresh"}
                        </button>
                      </div>
                      <p className="form-note">
                        This list refreshes automatically while the section is open.
                      </p>
                      {tenantMembershipError && (
                        <p className="feedback feedback-error" role="alert">
                          {tenantMembershipError}
                        </p>
                      )}
                      {tenantMembershipLoading && !visibleTenantMembership && (
                        <p className="form-note">Loading membership…</p>
                      )}
                      {visibleTenantMembership && (
                        <div className="tenant-membership-columns">
                          <div>
                            <h4>
                              Members ({visibleTenantMembership.members.length})
                            </h4>
                            {visibleTenantMembership.members.length > 0 ? (
                              <ul className="tenant-membership-list">
                                {visibleTenantMembership.members.map((member) => (
                                  <li key={member.userId}>
                                    <span>{member.email}</span>
                                    <span className="membership-role">
                                      {member.role}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="form-note">No members found.</p>
                            )}
                          </div>
                          <div>
                            <h4>
                              Invites ({visibleTenantMembership.invites.length})
                            </h4>
                            {visibleTenantMembership.invites.length > 0 ? (
                              <ul className="tenant-membership-list">
                                {visibleTenantMembership.invites.map((invite) => (
                                  <li key={invite.id}>
                                    <span
                                      className={`invite-status invite-status-${invite.status}`}
                                    >
                                      {invite.status}
                                    </span>
                                    <span>
                                      Expires {formatDate(invite.expiresAt)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="form-note">No invites found.</p>
                            )}
                          </div>
                        </div>
                      )}
                    </section>
                  )}
                </div>
                {tenantFeedback && (
                  <p
                    className={`feedback feedback-${tenantFeedback.kind}`}
                    role="status"
                  >
                    {tenantFeedback.message}
                  </p>
                )}
              </details>
            </section>

            {selectedTenant && (
              <>
                <section className="upload-panel" aria-labelledby="upload-heading">
                  <div className="upload-panel-heading">
                    <div>
                      <span className="section-kicker">YOUR PRIVATE FILE VAULT</span>
                      <h2 id="upload-heading">Upload a file</h2>
                    </div>
                    <span className="demo-badge">AUTHENTICATED</span>
                  </div>

                  <form className="upload-form" onSubmit={handleUpload}>
                    <label className="file-picker" htmlFor="campus-file">
                      <span className="file-picker-icon" aria-hidden="true">
                        ↑
                      </span>
                      <span className="file-picker-copy">
                        <strong>
                          {selectedFile
                            ? selectedFile.name
                            : "Choose a file to upload"}
                        </strong>
                        <span>PDF, PNG, JPG, or DOCX · up to 15 MB</span>
                      </span>
                      <input
                        key={fileInputKey}
                        id="campus-file"
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.docx,application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                        onChange={(event) =>
                          setSelectedFile(
                            event.currentTarget.files?.[0] ?? null,
                          )
                        }
                      />
                      <span className="browse-button">Browse</span>
                    </label>
                    <button
                      className="upload-button"
                      type="submit"
                      disabled={
                        apiStatus !== "connected" ||
                        !selectedFile ||
                        isUploading
                      }
                    >
                      {isUploading ? "Uploading..." : "Upload file"}
                    </button>
                  </form>

                  {uploadFeedback && (
                    <p
                      className={`feedback feedback-${uploadFeedback.kind}`}
                      role="status"
                    >
                      {uploadFeedback.message}
                    </p>
                  )}

                  <p className="dev-warning">
                    Tenant selection is only a request; the API checks your
                    signed-in account's membership and role for every action.
                  </p>
                </section>

                <section
                  className="file-list-section"
                  aria-labelledby="files-heading"
                >
                  <div className="file-list-heading">
                    <div>
                      <span className="section-kicker">SAVED IN THIS TENANT</span>
                      <h2 id="files-heading">Your files</h2>
                    </div>
                    {!isLoadingFiles && filesTenantId === selectedTenantId && (
                      <span className="file-count">
                        {files.length} {files.length === 1 ? "file" : "files"}
                      </span>
                    )}
                  </div>

                  {fileFeedback && (
                    <p
                      className={`feedback feedback-${fileFeedback.kind}`}
                      role="status"
                    >
                      {fileFeedback.message}
                    </p>
                  )}

                  {isLoadingFiles || filesTenantId !== selectedTenantId ? (
                    <p className="empty-files">Loading this tenant's files...</p>
                  ) : files.length === 0 ? (
                    <p className="empty-files">
                      No files yet. Choose a file above to add your first one.
                    </p>
                  ) : (
                    <ul className="file-list">
                      {files.map((file) => (
                        <li className="file-entry" key={file.fileId}>
                          <div className="file-row">
                            <span className="file-type-mark" aria-hidden="true">
                              {file.fileName.split(".").pop()?.toUpperCase() ??
                                "FILE"}
                            </span>
                            <div className="file-details">
                              <strong title={file.fileName}>
                                {file.fileName}
                              </strong>
                              <span>
                                Version {file.version} · {file.versionCount}{" "}
                                {file.versionCount === 1
                                  ? "version"
                                  : "versions"}{" "}
                                · {formatFileSize(file.sizeBytes)}
                              </span>
                            </div>
                            <div className="file-actions">
                              <button
                                className="text-button"
                                type="button"
                                disabled={
                                  busyFileId !== null || sharingFileId !== null
                                }
                                onClick={() => void handleCreateShare(file)}
                              >
                                {sharingFileId === file.fileId
                                  ? "Sharing..."
                                  : "Share"}
                              </button>
                              <button
                                className="text-button"
                                type="button"
                                aria-expanded={expandedFileId === file.fileId}
                                disabled={
                                  busyFileId !== null ||
                                  loadingVersionsFileId !== null
                                }
                                onClick={() => void handleToggleVersions(file)}
                              >
                                {expandedFileId === file.fileId
                                  ? "Hide history"
                                  : "History"}
                              </button>
                              <button
                                className="text-button"
                                type="button"
                                disabled={busyFileId !== null}
                                onClick={() => void handleDownload(file)}
                              >
                                Download latest
                              </button>
                              {selectedTenant.role === "owner" && (
                                <button
                                  className="text-button text-button-danger"
                                  type="button"
                                  disabled={busyFileId !== null}
                                  onClick={() => void handleDelete(file)}
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>
                          {shareLinks[file.fileId] && (
                            <div className="share-link-panel">
                              <p>
                                Version {shareLinks[file.fileId].version} ·
                                Anyone with this link can download until{" "}
                                {formatDate(
                                  shareLinks[file.fileId].expiresAt,
                                )}
                                .
                              </p>
                              <div className="share-link-controls">
                                <input
                                  aria-label={`Share link for ${file.fileName}`}
                                  readOnly
                                  value={getShareUrl(
                                    shareLinks[file.fileId].token,
                                  )}
                                  onFocus={(event) =>
                                    event.currentTarget.select()
                                  }
                                />
                                <button
                                  className="text-button"
                                  type="button"
                                  onClick={() =>
                                    void handleCopyShare(file.fileId)
                                  }
                                >
                                  Copy link
                                </button>
                              </div>
                            </div>
                          )}
                          {expandedFileId === file.fileId && (
                            <div
                              className="version-history"
                              aria-label={`Version history for ${file.fileName}`}
                            >
                              {loadingVersionsFileId === file.fileId ? (
                                <p className="version-history-message">
                                  Loading version history...
                                </p>
                              ) : (
                                (versionsByFile[file.fileId] ?? []).map(
                                  (version) => (
                                    <div
                                      className="version-row"
                                      key={version.version}
                                    >
                                      <div className="version-details">
                                        <strong>
                                          Version {version.version}
                                          {version.version === file.version
                                            ? " · Latest"
                                            : ""}
                                        </strong>
                                        <span>
                                          {version.fileName} ·{" "}
                                          {formatFileSize(version.sizeBytes)} ·{" "}
                                          {formatDate(version.createdAt)}
                                        </span>
                                      </div>
                                      <button
                                        className="text-button"
                                        type="button"
                                        disabled={busyFileId !== null}
                                        onClick={() =>
                                          void handleDownload(
                                            version,
                                            version.version,
                                          )
                                        }
                                      >
                                        Download
                                      </button>
                                    </div>
                                  ),
                                )
                              )}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </>
        )}

        <div className="card-footer">
          <span>Made for students, built for campus life.</span>
          <span className="footer-sparkle" aria-hidden="true">
            ✳
          </span>
        </div>
      </section>

      <footer className="page-footer">CAMPUSDRIVE · YOUR CAMPUS, ORGANIZED</footer>
    </main>
  );
}

export default App;
