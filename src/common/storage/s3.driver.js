import fs from "node:fs";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { dispositionFor } from "./disposition.js";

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

  const driver = {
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

    /* Upload a file already on disk, streamed (the length is known, as S3 needs) */
    putFile: async (key, filePath, { contentType } = {}) => {
      const { size } = await fs.promises.stat(filePath);
      await client.send(
        new PutObjectCommand({
          Bucket: s3Bucket,
          Key: key,
          Body: fs.createReadStream(filePath),
          ContentLength: size,
          ContentType: contentType,
          ...encryption
        })
      );
      return { key };
    },

    /* Every object under a prefix -> [{ key, size }] (1,000 per request) */
    list: async prefix => {
      const found = [];
      let token;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: s3Bucket, Prefix: prefix, ContinuationToken: token })
        );
        for (const item of page.Contents ?? []) found.push({ key: item.Key, size: Number(item.Size ?? 0) });
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return found;
    },

    /* Remove everything under a prefix, 1,000 per request -> objects removed */
    removePrefix: async prefix => {
      const objects = await driver.list(prefix);
      for (let i = 0; i < objects.length; i += 1000) {
        await client.send(
          new DeleteObjectsCommand({
            Bucket: s3Bucket,
            Delete: { Objects: objects.slice(i, i + 1000).map(object => ({ Key: object.key })), Quiet: true }
          })
        );
      }
      return objects.length;
    },

    /* An attachment unless it is a PDF or image without a file name (disposition.js, AUD-130) */
    signedUrl: (key, { fileName, contentType, expiresInSeconds = 900 } = {}) => {
      const { disposition, inline } = dispositionFor({ fileName, contentType });
      return getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: s3Bucket, Key: key, ...(!inline && { ResponseContentDisposition: disposition }) }),
        { expiresIn: expiresInSeconds }
      );
    }
  };
  return driver;
};
