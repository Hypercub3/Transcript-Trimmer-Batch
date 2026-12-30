const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/;
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export interface SplitFileName {
  baseName: string;
  ext: string;
}

export function splitFileName(fileName: string): SplitFileName {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot <= 0) {
    return { baseName: fileName, ext: '' };
  }
  return {
    baseName: fileName.slice(0, lastDot),
    ext: fileName.slice(lastDot),
  };
}

export type RenameValidationResult =
  | {
      ok: true;
      fileName: string;
      baseName: string;
      ext: string;
      unchanged: boolean;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Validates a requested new file name (base name or full name with the same extension)
 * against Windows file-naming rules while preserving the original file extension.
 */
export function validateRenamedFileName(
  currentFileName: string,
  rawInput: string
): RenameValidationResult {
  const { ext } = splitFileName(currentFileName);
  let baseName = rawInput.trim();

  if (ext && baseName.toLowerCase().endsWith(ext.toLowerCase()) && baseName.length > ext.length) {
    baseName = baseName.slice(0, -ext.length).trim();
  }

  if (!baseName) {
    return { ok: false, error: 'File name cannot be empty.' };
  }

  if (ILLEGAL_FILENAME_CHARS.test(baseName)) {
    return { ok: false, error: 'File name cannot contain < > : " / \\ | ? *' };
  }

  if (/[. ]$/.test(baseName)) {
    return { ok: false, error: 'File name cannot end with a space or period.' };
  }

  if (RESERVED_WINDOWS_NAMES.test(baseName)) {
    return { ok: false, error: `"${baseName}" is a reserved Windows file name.` };
  }

  const nextFileName = `${baseName}${ext}`;
  return {
    ok: true,
    fileName: nextFileName,
    baseName,
    ext,
    unchanged: nextFileName === currentFileName,
  };
}
