import { expose } from "electron-worker-threads/worker";
import db from "../data/embeddings-database";

expose(db);
