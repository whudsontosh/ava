// Imported first by main.ts, so the old data folder is copied before any other module reads settings.
import { migrateData } from './rename';

migrateData();
