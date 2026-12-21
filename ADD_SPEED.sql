-- Execute 1x no Turso / banco (libSQL ou SQLite/Postgres):
-- Turso CLI: turso db shell SEU_DB < ADD_SPEED.sql
ALTER TABLE Rota ADD COLUMN currentSpeedKmh REAL;
