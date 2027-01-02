export class WalletError extends Error {
  constructor(message, code = "WALLET_ERROR", status) {
    super(message);
    this.name = "WalletError";
    this.code = code;
    this.status = status;
  }
}
