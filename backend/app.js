import express from "express";
import cors from "cors";

import dogsRouter from "./routes/dogs.js";
import observationsRouter from "./routes/observations.js";
import remarksRouter from "./routes/remarks.js";
import reviewRouter from "./routes/review.js";
import casesRouter from "./routes/cases.js";
import careEventsRouter from "./routes/careEvents.js";
import askRouter from "./routes/ask.js";

const app = express();
app.use(cors());
app.use(express.json());

app.get("/api/health", (req, res) => res.json({ status: "ok" }));
app.use("/api/dogs", dogsRouter);
app.use("/api/observations", observationsRouter);
app.use("/api/remarks", remarksRouter);
app.use("/api/review", reviewRouter);
app.use("/api/cases", casesRouter);
app.use("/api/care-events", careEventsRouter);
app.use("/api/ask", askRouter);

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || "Internal server error" });
});

export default app;
