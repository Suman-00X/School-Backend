import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/* AWS S3 or any S3-compatible store (MinIO, R2, Spaces) via S3_ENDPOINT.
   Credentials come from the standard AWS environment/role chain. */
/* Server-side encryption parameters for every upload (AUD-065): AES256 by default on AWS */
export const serverSideEncryption = ({ s3ServerSideEncryption, s3KmsKeyId, s3Endpoint }) => {
  const mode = (s3ServerSideEncryption || (s3Endpoint ? "none" : "AES256")).trim();
  if (mode.toLowerCase() === "none") return {};
  if (mode === "AES256") return { ServerSideEncryption: "AES256" };
  if (mode === "aws:kms") return { ServerSideEncryption: "aws:kms", ...(s3KmsKeyId && { SSEKMSKeyId: s3KmsKeyId }) };
  throw new Error(`S3_SSE must be AES256, aws:kms or none (got "${mode}")`);
};

export const createS3Driver = options => {
  const { s3Bucket, s3Region, s3Endpoint } = options;
  if (!s3Bucket) throw new Error("STORAGE_DRIVER=s3 requires S3_BUCKET");
  const encryption = serverSideEncryption(options);
  const client = new S3Client({
    region: s3Region,
    ...(s3Endpoint && { endpoint: s3Endpoint, forcePathStyle: true })
  });

  return {
    name: "s3",

    put: async (key, body, { contentType } = {}) => {
      await client.send(
        new PutObjectCommand({ Bucket: s3Bucket, Key: key, Body: body, ContentType: contentType, ...encryption })
      );
      return { key };
    },

    getStream: async key => (await client.send(new GetObjectCommand({ Bucket: s3Bucket, Key: key }))).Body,

    remove: async key => {
      await client.send(new DeleteObjectCommand({ Bucket: s3Bucket, Key: key }));
    },

    signedUrl: (key, { fileName, expiresInSeconds = 900 } = {}) =>
      getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: s3Bucket,
          Key: key,
          ...(fileName && { ResponseContentDisposition: `attachment; filename="${encodeURIComponent(fileName)}"` })
        }),
        { expiresIn: expiresInSeconds }
      )
  };
};
