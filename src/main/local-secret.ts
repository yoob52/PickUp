import { safeStorage } from "electron";

const SAFE_PREFIX = "safe:v1:";

/** 本机凭据（Notion Token、AI API Key）统一用系统密钥链加密；label 只用于错误提示。 */
export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••";
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

export function encryptSecret(plain: string, label: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return "";
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(`系统密钥链当前不可用，无法安全加密保存 ${label}。`);
  }
  const encrypted = safeStorage.encryptString(trimmed);
  return `${SAFE_PREFIX}${encrypted.toString("base64")}`;
}

export function decryptSecret(stored: string, label: string): string {
  if (!stored) return "";
  if (stored.startsWith(SAFE_PREFIX)) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(`系统密钥链当前不可用，无法解密本机 ${label}。`);
    }
    const raw = Buffer.from(stored.slice(SAFE_PREFIX.length), "base64");
    return safeStorage.decryptString(raw);
  }
  throw new Error(`本机保存的 ${label} 格式不受支持，请重新配置。`);
}
