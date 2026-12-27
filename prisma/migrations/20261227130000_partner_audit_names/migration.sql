-- Partner loans are a capital instrument. The audit log names the partner rows.
ALTER TYPE "CapitalInstrument" ADD VALUE IF NOT EXISTS 'LOAN';
ALTER TYPE "RecordRef" ADD VALUE IF NOT EXISTS 'PROFIT_SHARING_RULE';
ALTER TYPE "RecordRef" ADD VALUE IF NOT EXISTS 'UNIT_ALLOCATION';
ALTER TYPE "RecordRef" ADD VALUE IF NOT EXISTS 'SHARE_LEDGER';
