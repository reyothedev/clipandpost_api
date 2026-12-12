import dotenv from "dotenv";

dotenv.config();

const port = parseInt(process.env.PORT, 10) || 5000;
const backendUrl = process.env.BACKEND_URL || `http://localhost:${port}`;

export const config = {
  port,
  nodeEnv: process.env.NODE_ENV || "development",
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:3000",
  backendUrl,
  isProduction: process.env.NODE_ENV === "production",
  supabase: {
    url: process.env.SUPABASE_URL || "",
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
    anonKey: process.env.SUPABASE_ANON_KEY || "",
  },
  instagram: {
    appId: process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID || "",
    appSecret:
      process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || "",
    configId: process.env.INSTAGRAM_CONFIG_ID || null,
    graphApiVersion: process.env.INSTAGRAM_GRAPH_API_VERSION || "v21.0",
    redirectUri:
      process.env.INSTAGRAM_REDIRECT_URI ||
      `${backendUrl}/api/instagram/callback`,
    scopes:
      process.env.INSTAGRAM_SCOPES ||
      "instagram_business_basic,instagram_business_content_publish",
    webhookVerifyToken: process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || "",
  },
  r2: {
    accountId: process.env.R2_ACCOUNT_ID || "",
    endpoint: process.env.R2_ENDPOINT || "",
    bucketName: process.env.R2_BUCKET_NAME || "",
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
    publicUrl: process.env.R2_PUBLIC_BASE_URL || "",
  },
  cronSecret: process.env.CRON_SECRET || "",
  tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || "",
};

export default config;
