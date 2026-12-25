import type { Id } from "@convex/_generated/dataModel";

const DB_NAME = "lawn-upload-resume";
const DB_VERSION = 1;
const STORE_NAME = "sessions";
const RESUME_SESSION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export type UploadCreationIntent =
  | {
      kind: "standalone";
      projectId: Id<"projects">;
    }
  | {
      kind: "version";
      sourceVideoId: Id<"videos">;
      versionStackId: Id<"videos">;
    };

export type MultipartUploadResumeSession = {
  videoId: Id<"videos">;
  creationIntent: UploadCreationIntent;
  fileFingerprint: string;
  uploadId: string;
  updatedAt: number;
};

export function uploadCreationIntentsMatch(
  session: MultipartUploadResumeSession,
  intent: UploadCreationIntent,
) {
  const sessionIntent = session.creationIntent;
  // Browsers can still hold records an older release stored without these fields.
  if (!sessionIntent) return false;
  if (sessionIntent.kind === "standalone") {
    return intent.kind === "standalone" && sessionIntent.projectId === intent.projectId;
  }
  return intent.kind === "version" && sessionIntent.versionStackId === intent.versionStackId;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error ?? new Error("Failed to open upload resume DB"));
    request.onupgradeneeded = () => {
      // Nothing here reads the index, but earlier releases need it if a deploy is rolled back.
      request.result
        .createObjectStore(STORE_NAME, { keyPath: "videoId" })
        .createIndex("by_fingerprint", "fileFingerprint");
    };
    request.onsuccess = () => resolve(request.result);
  });
}

function runTransaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, mode);
        const request = run(transaction.objectStore(STORE_NAME));
        transaction.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error ?? new Error("Upload resume DB transaction aborted"));
        };
      }),
  );
}

export async function saveUploadResumeSession(session: MultipartUploadResumeSession) {
  try {
    await runTransaction("readwrite", (store) => store.put({ ...session, updatedAt: Date.now() }));
  } catch {
    // Resume persistence is best-effort and must not block uploads.
  }
}

export async function deleteUploadResumeSession(videoId: Id<"videos">) {
  try {
    await runTransaction("readwrite", (store) => store.delete(videoId));
  } catch {
    // No-op when IndexedDB is unavailable.
  }
}

export async function findUploadResumeSessionByFingerprint(
  fingerprint: string,
  intent: UploadCreationIntent,
) {
  try {
    const allSessions = await runTransaction<MultipartUploadResumeSession[]>("readonly", (store) =>
      store.getAll(),
    );
    const cutoff = Date.now() - RESUME_SESSION_MAX_AGE_MS;
    await Promise.all(
      allSessions
        .filter((session) => session.updatedAt < cutoff)
        .map((session) => deleteUploadResumeSession(session.videoId)),
    );
    return allSessions
      .filter(
        (session) =>
          session.fileFingerprint === fingerprint &&
          session.updatedAt >= cutoff &&
          uploadCreationIntentsMatch(session, intent),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  } catch {
    return undefined;
  }
}
