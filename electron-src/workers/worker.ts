import { expose } from "electron-worker-threads/worker";
import db from "../data/database";

expose(db);
