import { createRookApp } from "./app.js";
import { ROOK_SERVER_CONFIG } from "./config.js";

const app = createRookApp();

app.listen(ROOK_SERVER_CONFIG.port, () => {
  console.log(
    `[ROOK server] listening on port ${ROOK_SERVER_CONFIG.port} (network=${ROOK_SERVER_CONFIG.network}, corsOrigins=${ROOK_SERVER_CONFIG.corsOrigins.length}, trustProxy=${String(ROOK_SERVER_CONFIG.trustProxy)})`
  );
});
