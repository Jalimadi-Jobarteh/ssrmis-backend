import multer from "multer";
import { MAX_UPLOAD_BYTES } from "../services/documentService.js";

// Files are held in memory (max 2 MB, 1 file), inspected, then sent to private storage.
// The form field must be named "document".
export const uploadOne = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10 } }).single("document");
