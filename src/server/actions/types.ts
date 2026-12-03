export interface ActionState {
  ok: boolean;
  error?: string;
  message?: string;
  /** Valor que sólo se muestra una vez (p. ej. una clave API recién creada). */
  secret?: string;
  data?: unknown;
  at?: number;
}
