const encoder = new TextEncoder();

export async function verifyDiscordSignature(
  publicKeyHex: string,
  signatureHex: string,
  timestamp: string,
  body: Uint8Array,
): Promise<boolean> {
  const publicKey = fromHex(publicKeyHex);
  const signature = fromHex(signatureHex);
  if (!publicKey || publicKey.byteLength !== 32 || !signature || signature.byteLength !== 64) return false;

  const timestampBytes = encoder.encode(timestamp);
  const signedMessage = new Uint8Array(timestampBytes.byteLength + body.byteLength);
  signedMessage.set(timestampBytes);
  signedMessage.set(body, timestampBytes.byteLength);

  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, signature, signedMessage);
  } catch {
    return false;
  }
}

export async function encryptSecret(plaintext: string, base64Key: string): Promise<string> {
  const keyBytes = fromBase64(base64Key);
  if (keyBytes.byteLength !== 32) throw new Error("BOT_ENCRYPTION_KEY must be 32 bytes encoded as base64");

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext));
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(envelope: string, base64Key: string): Promise<string> {
  const [version, ivPart, ciphertextPart] = envelope.split(".");
  if (version !== "v1" || !ivPart || !ciphertextPart) throw new Error("Unsupported encrypted secret format");

  const keyBytes = fromBase64(base64Key);
  if (keyBytes.byteLength !== 32) throw new Error("BOT_ENCRYPTION_KEY must be 32 bytes encoded as base64");
  const iv = fromBase64Url(ivPart);
  const ciphertext = fromBase64Url(ciphertextPart);
  if (iv.byteLength !== 12) throw new Error("Invalid encrypted secret IV");

  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}

function fromHex(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]+$/i.test(value) || value.length % 2 !== 0) return null;
  const output = new Uint8Array(new ArrayBuffer(value.length / 2));
  for (let index = 0; index < output.length; index += 1) {
    output[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return output;
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const output = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) output[index] = binary.charCodeAt(index);
  return output;
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return fromBase64(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
}

function toBase64Url(value: Uint8Array<ArrayBuffer>): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
