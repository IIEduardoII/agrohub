import { getDb } from "./db";

try {
  await getDb();
  console.log("Migrações SQLite aplicadas; banco pronto.");
} catch (error) {
  console.error("Falha ao inicializar o banco SQLite:", error);
  process.exitCode = 1;
}
