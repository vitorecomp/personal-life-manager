/** Response shapes of `/api/auth/*` (operator session, personal access tokens, pairing QR). */
export interface ApiTokenSummary {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  last_used_at?: string | null;
  revoked_at?: string | null;
  created_at: string;
}

export interface CreatedPatResponse {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  scopes: string[];
  created_at: string;
}

export interface PairingQrResponse {
  primary_url: string;
  fallback_url?: string | null;
  token: string;
  token_id?: string;
  token_name: string;
  qr_payload_json: string;
  created_at?: string;
}
