import axios from 'axios';
import { logger } from '@lorehelm/data-schemas';
import { ragContextFromRequest } from './ragContext';

interface DeleteRagFileParams {
  /** Authenticated request; missing or conflicting tenant/principal scope is rejected. */
  req: Parameters<typeof ragContextFromRequest>[0];
  /** The file object. Must have `embedded` and `file_id` properties. */
  file: {
    file_id: string;
    embedded?: boolean;
    tenantId?: string;
  };
}

/**
 * Deletes embedded document(s) from the RAG API.
 * This is a shared utility function used by all file storage strategies
 * (S3, Azure, Firebase, Local) to delete RAG embeddings when a file is deleted.
 *
 * @param params - The parameters object.
 * @param params.req - The authenticated request, not client-supplied identity.
 * @param params.file - The authorized Mongo File record, including its tenantId.
 * @returns Returns true if deletion was successful or skipped, false if there was an error.
 * @throws When a persisted RAG operation has missing or mismatched resource scope.
 */
export async function deleteRagFile({ req, file }: DeleteRagFileParams): Promise<boolean> {
  if (!file.embedded || !process.env.RAG_API_URL) {
    return true;
  }

  const context = ragContextFromRequest(req);
  const ragFileId = context.fileIdForRecord(file);
  const jwtToken = context.createJwt();

  try {
    await axios.delete(`${process.env.RAG_API_URL}/documents`, {
      headers: {
        Authorization: `Bearer ${jwtToken}`,
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      data: [ragFileId],
    });
    logger.debug('[deleteRagFile] Deleted RAG document');
    return true;
  } catch (error) {
    const axiosError = error as { response?: { status?: number }; message?: string };
    if (axiosError.response?.status === 404) {
      logger.warn('[deleteRagFile] RAG document already absent');
      return true;
    } else {
      logger.error('[deleteRagFile] Error deleting document from RAG API');
      return false;
    }
  }
}
