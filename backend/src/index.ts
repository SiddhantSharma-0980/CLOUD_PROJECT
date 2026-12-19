import dotenv from "dotenv";
import cors from "cors";
import express from "express";
import path from "node:path";
import { authRoutes, initializeAuthStore } from "./auth";
import { connectToDatabase } from "./database";
import { fileRoutes, initializeFileStore, shareRoutes } from "./files";
import { connectToStorage } from "./storage";

dotenv.config({ path: path.resolve(__dirname, "../.env") });

const app = express();
const port = Number(process.env.PORT) || 3000;
const frontendOrigins = new Set(
  (process.env.FRONTEND_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const isLocalDevelopment =
  process.env.npm_lifecycle_event === "dev" &&
  process.env.NODE_ENV !== "production";

app.use(
  cors({
    credentials: true,
    origin: (origin, callback) => {
      let isLocalDevelopmentOrigin = false;

      if (origin && isLocalDevelopment) {
        try {
          const parsedOrigin = new URL(origin);
          isLocalDevelopmentOrigin =
            parsedOrigin.protocol === "http:" &&
            parsedOrigin.hostname === "localhost";
        } catch {
          isLocalDevelopmentOrigin = false;
        }
      }

      callback(
        null,
        !origin || frontendOrigins.has(origin) || isLocalDevelopmentOrigin,
      );
    },
  }),
);
app.use(express.json({ limit: "16kb" }));

app.get("/health", (_request, response) => {
  response.json({
    status: "ok",
    service: "campusdrive-api",
  });
});

app.use("/files", fileRoutes);
app.use("/shares", shareRoutes);
app.use(authRoutes);

async function startServer(): Promise<void> {
  await connectToDatabase();
  await connectToStorage();
  await initializeAuthStore();
  await initializeFileStore();
  app.listen(port, () => {
    console.log(`CampusDrive API is running on port ${port}`);
  });
}

void startServer().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : "An unknown startup error occurred.";
  console.error(`CampusDrive API failed to start: ${message}`);
  process.exitCode = 1;
});
