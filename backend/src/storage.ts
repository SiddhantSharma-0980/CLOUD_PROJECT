import { createClient } from "@supabase/supabase-js";

type SupabaseStorage = ReturnType<typeof createClient>["storage"];

let supabaseStorage: SupabaseStorage | undefined;
let storageBucketName: string | undefined;

export async function connectToStorage(): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in backend/.env.",
    );
  }

  let projectOrigin: string;

  try {
    projectOrigin = new URL(supabaseUrl).origin;
  } catch {
    throw new Error("SUPABASE_URL must be a valid Supabase project URL.");
  }

  const client = createClient(projectOrigin, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const { data: buckets, error } = await client.storage.listBuckets();

  if (error) {
    throw new Error(
      "Could not connect to Supabase Storage. Check the project URL, service role key, and Storage access.",
    );
  }

  const bucketName =
    process.env.SUPABASE_STORAGE_BUCKET?.trim() || "campusdrive-files";
  const bucket = buckets.find((candidate) => candidate.name === bucketName);

  if (!bucket) {
    throw new Error(
      `The private Supabase Storage bucket "${bucketName}" was not found.`,
    );
  }

  if (bucket.public) {
    throw new Error(
      `The Supabase Storage bucket "${bucketName}" must be private.`,
    );
  }

  supabaseStorage = client.storage;
  storageBucketName = bucketName;
  console.log("Connected to Supabase Storage.");
}

export function getStorage() {
  if (!supabaseStorage || !storageBucketName) {
    throw new Error("The Supabase Storage connection has not been established.");
  }

  return supabaseStorage.from(storageBucketName);
}
