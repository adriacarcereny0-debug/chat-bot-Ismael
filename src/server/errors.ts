/** Señal para reprogramar un job sin contarlo como error de negocio. */
export class RetryLater extends Error {
  constructor(public readonly delayMs: number, msg = "Reintentar más tarde") {
    super(msg);
    this.name = "RetryLater";
  }
}
