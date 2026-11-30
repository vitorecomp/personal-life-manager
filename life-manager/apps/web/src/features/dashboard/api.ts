/**
 * Record shapes the Room Monitor reads from `/api/dashboards`, `/api/widgets/*`, `/api/life-score`,
 * `/api/servers` and the other domains' summary endpoints it renders as widgets.
 */
export interface GridRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DashboardWidgetRecord {
  id: string;
  dashboard_id: string;
  title: string;
  source_kind: 'builtin' | 'command' | 'http' | 'sql' | 'hermes';
  renderer_kind: 'kpi' | 'sparkline' | 'waffle' | 'bar' | 'table' | 'terminal' | 'custom_module';
  grid_rect?: GridRect;
  grid_x?: number;
  grid_y?: number;
  grid_w?: number;
  grid_h?: number;
  source_config?: Record<string, any>;
  refresh_interval_seconds?: number;
  cached_payload?: any;
  last_refreshed_at?: string | null;
  sort_order?: number;
}

export interface DashboardDeckRecord {
  id: string;
  slug: string;
  title: string;
  cycle_seconds: number;
  in_rotation: boolean;
  sort_order: number;
  layout_cols: number;
  layout_rows: number;
  widgets?: DashboardWidgetRecord[];
}

export interface LifeScoreResponse {
  composite_score: number;
  score?: number;
  pillars: {
    focus: number;
    routines: number;
    goals: number;
    learning: number;
    wealth: number;
  };
  computed_at?: string;
}

export interface ServerNodeRecord {
  id: string;
  name: string;
  host: string;
  port: number;
  check_type: 'tcp' | 'http';
  http_url?: string | null;
  status: 'online' | 'degraded' | 'offline' | 'unknown';
  last_latency_ms?: number | null;
  last_message?: string | null;
  latency_history_ms?: number[];
  last_checked_at?: string | null;
  tags?: string[];
}

export interface ServerSummaryResponse {
  total: number;
  online: number;
  degraded: number;
  offline: number;
  unknown: number;
  avg_latency_ms?: number | null;
}

export interface TimeStatsRecord {
  today_seconds: number;
  week_seconds?: number;
  deep_work_week_seconds?: number;
  learning_week_seconds?: number;
  hourly_buckets_24h?: number[];
  barcode_buckets_96?: number[];
  focus_capacity_minutes?: number;
  planned_today_minutes?: number;
  actual_today_minutes?: number;
}

export interface RoutineStreakRecord {
  routine_item_id: string;
  title: string;
  current_streak: number;
  longest_streak?: number;
  completion_rate_30d_pct?: number;
}

export interface RoutineHeatmapDayRecord {
  date: string;
  completed_count: number;
  total_count: number;
  completion_ratio: number;
}

export interface RoutineAnalyticsRecord {
  streaks?: RoutineStreakRecord[];
  matrix_8x12?: boolean[];
  consistency_score_pct?: number;
  heatmap_365d?: RoutineHeatmapDayRecord[];
  routine_adherence?: Array<{
    routine_id: string;
    routine_name: string;
    adherence_pct: number;
  }>;
}

export interface AllocationRecord {
  base_currency?: 'BRL' | 'USD' | string;
  total_brl_cents?: number;
  total_usd_cents?: number;
  fx_usd_brl?: number | string;
  waffle_tiles?: Array<{
    tile_index: number;
    symbol: string;
    asset_class?: string;
  }>;
  recommendations?: Array<{
    asset_id?: string;
    symbol: string;
    current_weight_pct?: number | string;
    target_weight_pct?: number | string;
  }>;
}

export interface FireProjectionRecord {
  current_net_worth_brl_cents?: number;
  fi_target_brl_cents?: number;
  fire_number_cents?: number;
  years_to_fi?: number;
  months_to_fi?: number;
  progress_pct?: number;
  fi_progress_pct?: number;
  passive_income_coverage_pct?: number;
  unreachable?: boolean;
}

export interface MonthlyPlanRecord {
  month: string;
  currency?: 'BRL' | 'USD' | string;
  salary_income_cents?: number;
  planned_spend_cents?: number;
  actual_spend_cents?: number | null;
  planned_investment_cents?: number;
  actual_invested_cents?: number;
  investable_surplus_cents?: number;
  savings_rate_pct?: number;
}

export interface GoalRecord {
  id: string;
  year?: number;
  pillar?: string;
  code?: string;
  title: string;
  status?: string;
  progress_pct?: number | string;
}

export interface CourseRecord {
  id: string;
  title: string;
  provider?: string;
  status?: string;
  total_items?: number;
  completed_items?: number;
  total_lessons?: number;
  completed_lessons?: number;
  progress_pct?: number | string;
}

export interface AgentRecord {
  id: string;
  slug?: string;
  name: string;
  knight_archetype?: 'paladin' | 'vanguard' | 'lore_warden' | 'inquisitor' | 'artificer' | string;
  crest_color?: string;
  enabled?: boolean;
  hp_pct?: number;
  ep_pct?: number;
  is_paused?: boolean;
}

export interface VaultNoteRecord {
  path: string;
  title: string;
  folder?: string;
  updated_at?: string | null;
}
