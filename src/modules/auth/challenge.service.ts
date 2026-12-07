import crypto from "node:crypto";
import type { ResultSetHeader } from "mysql2";
import { connection } from "../../infra/database.ts";

type ChallengeProvider = "apple" | "facebook";

export function hashNonce(nonce: string) {
  return crypto.createHash("sha256").update(nonce).digest("hex");
}

export async function createOAuthChallenge(provider: ChallengeProvider) {
  const challengeId = crypto.randomBytes(32).toString("hex");
  const nonce = crypto.randomBytes(32).toString("hex");

  await connection.execute(
    `INSERT INTO oauth_login_challenge (id, provider, nonce_hash, expires_at)
     VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 5 MINUTE))`,
    [challengeId, provider, hashNonce(nonce)],
  );

  return { challengeId, nonce };
}

export async function consumeOAuthChallenge(
  provider: ChallengeProvider,
  challengeId: string,
  nonce: string,
) {
  const [result] = await connection.execute<ResultSetHeader>(
    `DELETE FROM oauth_login_challenge
     WHERE id = ? AND provider = ? AND nonce_hash = ? AND expires_at > NOW()`,
    [challengeId, provider, hashNonce(nonce)],
  );

  return result.affectedRows === 1;
}
