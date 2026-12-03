import postgres from "postgres";
import { migrate } from "../../scripts/migrate";

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
export const TEST_DB = "mb_test";

export default async function setup() {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${TEST_DB} with (force)`);
  await admin.unsafe(`create database ${TEST_DB}`);
  await admin.end();
  const url = ADMIN_URL.replace(/\/[^/]*$/, `/${TEST_DB}`);
  await migrate(url, { authStub: true });
}
