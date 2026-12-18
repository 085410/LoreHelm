const fs = require('fs');
const axios = require('axios');
const FormData = require('form-data');
const { logger } = require('@lorehelm/data-schemas');
const { FileSources } = require('@lorehelm/data-provider');
const { deleteRagFile, ragContextFromRequest } = require('@lorehelm/api');

/**
 * Deletes vectors for an authorized Mongo File through the tenant-scoped RAG contract.
 *
 * @param {ServerRequest} req - The request object from Express.
 * @param {MongoFile} file - The authorized File record, including tenantId and file_id.
 *
 * @returns {Promise<void>}
 *          A promise that resolves when the file has been successfully deleted, or throws an error if the
 *          tenant scope is invalid or if there is an error in deletion.
 */
const deleteVectors = async (req, file) => {
  if (!(await deleteRagFile({ req, file }))) {
    throw new Error('An error occurred during vector deletion.');
  }
};

/**
 * Uploads a file to the configured Vector database
 *
 * @param {Object} params - The params object.
 * @param {Object} params.req - The request object from Express. It should have a `user` property with an `id` representing the user
 * @param {Express.Multer.File} params.file - The file object, which is part of the request. The file object should
 *                                     have a `path` property that points to the location of the uploaded file.
 * @param {string} params.file_id - The file ID.
 * @param {string} [params.entity_id] - The entity ID for shared resources.
 * @param {Object} [params.storageMetadata] - Storage metadata for dual storage pattern.
 *
 * @returns {Promise<{ filepath: string, bytes: number }>}
 *          A promise that resolves to an object containing:
 *            - filepath: The path where the file is saved.
 *            - bytes: The size of the file in bytes.
 */
async function uploadVectors({ req, file, file_id, entity_id, storageMetadata }) {
  if (!process.env.RAG_API_URL) {
    throw new Error('RAG_API_URL not defined');
  }

  try {
    const context = ragContextFromRequest(req);
    const ragFileId = context.deriveFileId(file_id);
    const ragEntityId = entity_id == null ? undefined : context.deriveEntityId('AGENT', entity_id);
    const jwtToken = context.createJwt();
    const formData = new FormData();
    formData.append('file_id', ragFileId);
    formData.append('file', fs.createReadStream(file.path));
    if (ragEntityId) {
      formData.append('entity_id', ragEntityId);
    }

    // Include storage metadata for RAG API to store with embeddings
    if (storageMetadata) {
      formData.append('storage_metadata', JSON.stringify(storageMetadata));
    }

    const formHeaders = formData.getHeaders();

    const response = await axios.post(`${process.env.RAG_API_URL}/embed`, formData, {
      headers: {
        Authorization: `Bearer ${jwtToken}`,
        accept: 'application/json',
        ...formHeaders,
      },
    });

    const responseData = response.data;

    if (responseData.known_type === false) {
      throw new Error(`File embedding failed. The filetype ${file.mimetype} is not supported`);
    }

    if (!responseData.status) {
      throw new Error('File embedding failed.');
    }

    return {
      bytes: file.size,
      filename: file.originalname,
      filepath: FileSources.vectordb,
      embedded: Boolean(responseData.known_type),
    };
  } catch {
    logger.error('Error uploading vectors');
    throw new Error('An error occurred during vector upload.');
  }
}

module.exports = {
  deleteVectors,
  uploadVectors,
};
