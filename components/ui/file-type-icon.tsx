import {
  FileArchiveIcon, FileAudioIcon, FileCodeIcon, FileIcon, FileImageIcon, FileSpreadsheetIcon, FileTextIcon, FileVideoIcon,
} from "lucide-react";

// Its own module, away from file-preview: chat Markdown shows these icons, and file-preview loads Markdown lazily.

const ARCHIVE = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i;
const SHEET = /\.(csv|tsv|xlsx?|numbers|ods)$/i;
const CODE = /\.(m?[jt]sx?|py|rb|go|rs|java|c|cpp|h|swift|kt|sh|json|ya?ml|toml|html?|css|sql)$/i;

/** The icon for a kind of file, from its type and name. */
export function FileTypeIcon({ name, contentType = "", className }: { name: string; contentType?: string; className?: string }) {
  const Icon = contentType.startsWith("image/") ? FileImageIcon
    : contentType.startsWith("video/") ? FileVideoIcon
    : contentType.startsWith("audio/") ? FileAudioIcon
    : ARCHIVE.test(name) || /zip|compressed|x-tar/.test(contentType) ? FileArchiveIcon
    : SHEET.test(name) ? FileSpreadsheetIcon
    : CODE.test(name) ? FileCodeIcon
    : contentType.startsWith("text/") || contentType === "application/pdf" || /\.(md|txt|pdf|docx?|rtf|pages|odt)$/i.test(name) ? FileTextIcon
    : FileIcon;
  return <Icon className={className} aria-hidden />;
}
