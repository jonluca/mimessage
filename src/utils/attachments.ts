import type { Message } from "../interfaces";

type FileInfo = Pick<Message, "filename" | "transfer_name" | "mime_type">;
const IMAGES = new Set([
  "bmp",
  "gif",
  "heic",
  "heics",
  "heif",
  "ico",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "tif",
  "tiff",
  "webp",
]);
const VIDEOS = new Set(["3gp", "avi", "m4v", "mov", "mp4", "webm"]);

export const getExternalHttpUrl = (value: string | null) => {
  const url = value && URL.parse(value.trim());
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url : null;
};

export const attachmentUrl = ({ filename }: Pick<Message, "filename">) =>
  filename ? "mimessage-asset://attachment/?path=" + encodeURIComponent(filename) : "";

export const getFileLabel = (file: FileInfo) => {
  const name = (file.transfer_name || file.filename)?.split("/").at(-1) || "Attachment";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

export const getFileExtension = (file: FileInfo) => {
  const name = getFileLabel(file);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export const isImageFile = (file: FileInfo, extension = getFileExtension(file)) =>
  file.mime_type?.toLowerCase().startsWith("image/") || IMAGES.has(extension);

export const isVideoFile = (file: FileInfo, extension = getFileExtension(file)) =>
  file.mime_type?.toLowerCase().startsWith("video/") || VIDEOS.has(extension);

export const isPluginPayloadAttachment = (file: FileInfo) => getFileExtension(file) === "pluginpayloadattachment";
