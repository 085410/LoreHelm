export const ARTIFACT_MIMES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
export type ArtifactExtension = keyof typeof ARTIFACT_MIMES;
export function artifactExtension(filename: string): ArtifactExtension | undefined {
  const extension = filename.toLowerCase().split('.').pop();
  return extension && Object.hasOwn(ARTIFACT_MIMES, extension)
    ? (extension as ArtifactExtension)
    : undefined;
}
export const ARTIFACT_FILE_BYTES: number = 10 * 1024 * 1024;
