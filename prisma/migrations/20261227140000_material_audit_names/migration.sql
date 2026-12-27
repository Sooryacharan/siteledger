-- Names the material rows the audit log writes. No new business tables.
ALTER TYPE "RecordRef" ADD VALUE IF NOT EXISTS 'BOQ_ITEM';
ALTER TYPE "RecordRef" ADD VALUE IF NOT EXISTS 'MATERIAL_ISSUE_LINE';
