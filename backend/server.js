import "dotenv/config";
import mongoose from "mongoose";
import app from "./app.js";
import { startCaseWorker } from "./services/caseWorker.js";
import { isArcadeConfigured } from "./services/arcadeService.js";

const PORT = process.env.PORT || 4000;
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017/dogos";

mongoose
  .connect(MONGODB_URI)
  .then(() => {
    app.listen(PORT, () => console.log(`DogOS backend listening on :${PORT}`));
    if (!isArcadeConfigured()) console.warn("Arcade is not configured: alerts are logged, NOT sent.");
    startCaseWorker();
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });
