import { Db, MongoClient } from "mongodb";

let mongoClient: MongoClient | undefined;

function getErrorCode(error: unknown, depth = 0): string | undefined {
  if (depth > 4 || typeof error !== "object" || error === null) {
    return undefined;
  }

  if ("code" in error && typeof error.code === "string") {
    return error.code;
  }

  if ("cause" in error) {
    return getErrorCode(error.cause, depth + 1);
  }

  return undefined;
}

export async function connectToDatabase(): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error(
      "MONGODB_URI is missing. Add your MongoDB Atlas connection string to backend/.env.",
    );
  }

  if (
    /<[^>]+>|db_username|percent_encoded_password|cluster-host/i.test(mongoUri)
  ) {
    throw new Error(
      "MONGODB_URI still contains example placeholders. Replace them with your Atlas connection string.",
    );
  }

  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 10_000,
  });

  try {
    await client.connect();
    await client.db().command({ ping: 1 });
  } catch (error: unknown) {
    await client.close();

    if (getErrorCode(error) === "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR") {
      throw new Error(
        "MongoDB TLS handshake failed. Check Atlas Network Access, outbound firewall or VPN settings, and Node.js TLS compatibility.",
      );
    }

    throw new Error(
      "Could not connect to MongoDB Atlas. Check MONGODB_URI, Atlas Network Access, and the database user credentials.",
    );
  }

  mongoClient = client;
  console.log("Connected to MongoDB Atlas.");
}

export function getDatabase(): Db {
  if (!mongoClient) {
    throw new Error("The MongoDB connection has not been established.");
  }

  return mongoClient.db();
}

export function getMongoClient(): MongoClient {
  if (!mongoClient) {
    throw new Error("The MongoDB connection has not been established.");
  }

  return mongoClient;
}
