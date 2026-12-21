import crypto from 'node:crypto';
import { getOmegaStatus } from './integrations/omega.ts';
import { getTirionStatus } from './integrations/tirion.ts';

let generatedEphemeralSessionSecret: string | null = null;

export function getSessionSecret(): string {
  const configured = process.env['SESSION_SECRET']?.trim();
  if (configured) return configured;
  if (!generatedEphemeralSessionSecret) {
    generatedEphemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return generatedEphemeralSessionSecret;
}

export function getAppUrl(): string {
  const raw = process.env['APP_URL']?.trim() || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getIntegrationEnvStatus() {
  const githubOAuthConfigured = Boolean(
    process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
  );
  const githubTokenConfigured = Boolean(process.env['GITHUB_TOKEN']?.trim());
  const tirionStatus = getTirionStatus();
  const omegaStatus = getOmegaStatus();
  const sonarqubeConfigured = Boolean(
    process.env['SONARQUBE_URL']?.trim() && process.env['SONARQUBE_TOKEN']?.trim(),
  );
  const geminiConfigured = Boolean(
    process.env['GEMINI_API_KEY']?.trim() &&
      process.env['GEMINI_API_KEY']?.trim() !== 'MY_GEMINI_API_KEY',
  );
  const databaseMode =
    process.env['DATABASE_URL']?.trim().startsWith('postgres') ? 'postgresql' : 'sqlite';

  return {
    databaseMode,
    github: {
      oauthConfigured: githubOAuthConfigured,
      tokenConfigured: githubTokenConfigured,
      configured: githubOAuthConfigured || githubTokenConfigured,
    },
    tirion: {
      configured: tirionStatus.configured,
      executablePathSet: Boolean(process.env['TIRION_EXECUTABLE_PATH']?.trim()),
    },
    omega: {
      configured: omegaStatus.configured,
    },
    sonarqube: {
      configured: sonarqubeConfigured,
      url: process.env['SONARQUBE_URL']?.trim() || null,
    },
    gemini: {
      configured: geminiConfigured,
    },
  };
}
