import type { IconCatalog } from "../icons/catalog";
import type { IconLibrary } from "../mcp/iconLibrary";

/** A few icons, as scripts/buildIcons.mjs lists them. */
export const catalog: IconCatalog = {
  icons: [
    {
      id: "aws/amazon-s3",
      name: "Amazon S3",
      groups: ["aws"],
      tags: "simple storage service bucket files",
    },
    {
      id: "logos/postgresql",
      name: "PostgreSQL",
      groups: ["logos", "databases"],
    },
    {
      id: "general/database",
      name: "Database",
      groups: ["general", "databases"],
      tags: "storage db",
      invert: true,
    },
    { id: "logos/nextjs", name: "Next.js", groups: ["logos"], invert: true },
    { id: "logos/javascript", name: "JavaScript", groups: ["logos"] },
    {
      id: "aws/amazon-s3-bucket-with-objects",
      name: "Amazon S3 Bucket With Objects",
      groups: ["aws"],
    },
    { id: "logos/mysql", name: "MySQL", groups: ["logos", "databases"] },
    { id: "logos/citroen", name: "Citroën", groups: ["logos"] },
    {
      id: "aws/amazon-managed-streaming-for-apache-kafka",
      name: "Amazon Managed Streaming for Apache Kafka",
      groups: ["aws"],
    },
  ],
  aliases: { js: "javascript", db: "database" },
};

export const getSVG = (id: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="${
    id === "logos/mysql" ? 64 : 256
  }" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/><!--${id}--></svg>`;

export const iconLibrary: IconLibrary = {
  getCatalog: async () => catalog,
  getSVG: async (id) => getSVG(id),
};
