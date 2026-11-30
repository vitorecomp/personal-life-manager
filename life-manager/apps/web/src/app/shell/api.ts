/** Response shape of `/api/health` used by the shell. */
export interface HealthResponse {
  status: string;
  db_online: boolean;
  redis_online?: boolean;
  hermes_gateway: 'online' | 'offline_mock';
  version?: string;
}
