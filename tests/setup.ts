import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-test-"));
process.env.SQLITE_PATH = path.join(dir, "twiggy.sqlite");
process.env.ORDER_SIM_INTERVAL_MS = process.env.ORDER_SIM_INTERVAL_MS || "40";
process.env.CONFIRMATION_TTL_MS = process.env.CONFIRMATION_TTL_MS || "600000";
process.env.TWIGGY_DISABLE_SIMULATOR = "0";
