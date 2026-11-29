PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS "AgendaWeek" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "startDate" TEXT NOT NULL,
    "label" TEXT,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" DATETIME,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgendaWeek_createdById_fkey"
        FOREIGN KEY ("createdById") REFERENCES "User" ("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "AgendaRoute" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "weekId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "regionCode" TEXT NOT NULL,
    "routeLabel" TEXT,
    "totalSlots" INTEGER NOT NULL DEFAULT 6,
    "driverId" TEXT,
    "secondDriverId" TEXT,
    "vehicleId" TEXT,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgendaRoute_weekId_fkey"
        FOREIGN KEY ("weekId") REFERENCES "AgendaWeek" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgendaRoute_driverId_fkey"
        FOREIGN KEY ("driverId") REFERENCES "Funcionario" ("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AgendaRoute_secondDriverId_fkey"
        FOREIGN KEY ("secondDriverId") REFERENCES "Funcionario" ("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AgendaRoute_vehicleId_fkey"
        FOREIGN KEY ("vehicleId") REFERENCES "Caminhao" ("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "AgendaEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "routeId" TEXT NOT NULL,
    "serviceDescription" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "budgetNumber" TEXT,
    "phone" TEXT,
    "locationLink" TEXT,
    "noComanda" BOOLEAN NOT NULL DEFAULT false,
    "comanda" TEXT,
    "cooperativaNome" TEXT,
    "pago" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'Normal',
    "observation" TEXT,
    "slotsConsumed" INTEGER NOT NULL DEFAULT 0,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgendaEntry_routeId_fkey"
        FOREIGN KEY ("routeId") REFERENCES "AgendaRoute" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "AgendaExtra" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "entryId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "observation" TEXT,
    "status" TEXT NOT NULL DEFAULT 'Normal',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgendaExtra_entryId_fkey"
        FOREIGN KEY ("entryId") REFERENCES "AgendaEntry" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "AgendaWeek_startDate_key"
    ON "AgendaWeek" ("startDate");
CREATE INDEX IF NOT EXISTS "AgendaWeek_archived_startDate_idx"
    ON "AgendaWeek" ("archived", "startDate");
CREATE INDEX IF NOT EXISTS "AgendaWeek_createdById_idx"
    ON "AgendaWeek" ("createdById");

CREATE INDEX IF NOT EXISTS "AgendaRoute_weekId_date_position_idx"
    ON "AgendaRoute" ("weekId", "date", "position");
CREATE INDEX IF NOT EXISTS "AgendaRoute_driverId_idx"
    ON "AgendaRoute" ("driverId");
CREATE INDEX IF NOT EXISTS "AgendaRoute_secondDriverId_idx"
    ON "AgendaRoute" ("secondDriverId");
CREATE INDEX IF NOT EXISTS "AgendaRoute_vehicleId_idx"
    ON "AgendaRoute" ("vehicleId");

CREATE INDEX IF NOT EXISTS "AgendaEntry_routeId_position_idx"
    ON "AgendaEntry" ("routeId", "position");
CREATE INDEX IF NOT EXISTS "AgendaEntry_clientName_idx"
    ON "AgendaEntry" ("clientName");
CREATE INDEX IF NOT EXISTS "AgendaEntry_budgetNumber_idx"
    ON "AgendaEntry" ("budgetNumber");
CREATE INDEX IF NOT EXISTS "AgendaEntry_status_idx"
    ON "AgendaEntry" ("status");

CREATE INDEX IF NOT EXISTS "AgendaExtra_entryId_idx"
    ON "AgendaExtra" ("entryId");