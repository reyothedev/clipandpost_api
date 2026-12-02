import dotenv from 'dotenv';

dotenv.config();

const port = parseInt(process.env.PORT, 10) || 5000;
const backendUrl = process.env.BACKEND_URL || `http://localhost:${port}`;

export const config = {
  port,
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
  backendUrl,
  isProduction: process.env.NODE_ENV === 'production',
  supabase: {
    url: process.env.SUPABASE_URL || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    anonKey: process.env.SUPABASE_ANON_KEY || ''
  },
  instagram: {
    appId: process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID || '',
    appSecret: process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || '',
    configId: process.env.INSTAGRAM_CONFIG_ID || null,
    redirectUri:
      process.env.INSTAGRAM_REDIRECT_URI || `${backendUrl}/api/instagram/callback`,
    scopes:
      process.env.INSTAGRAM_SCOPES ||
      'instagram_business_basic,instagram_business_content_publish'
  }
};

export default config;
