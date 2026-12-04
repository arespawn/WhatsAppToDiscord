import { createCipheriv, createHmac } from "node:crypto";
import { getMediaKeys } from "@whiskeysockets/baileys";

export const mediaKey = Buffer.alloc(32, 7);

export async function encryptTestMedia(plaintext, type) {
	const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, type);
	const cipher = createCipheriv("aes-256-cbc", cipherKey, iv);
	const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	const mac = createHmac("sha256", macKey)
		.update(iv)
		.update(ciphertext)
		.digest();
	return Buffer.concat([ciphertext, mac.subarray(0, 10)]);
}
