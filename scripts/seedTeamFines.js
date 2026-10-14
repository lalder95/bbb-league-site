require('dotenv').config();
const { MongoClient } = require('mongodb');

const SOURCE_URL = 'https://raw.githubusercontent.com/lalder95/AGS_Data/main/CSV/BBB_TeamFines.csv';

function toNumber(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(/[$,]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is required');
  }

  const baseYear = Number.parseInt(process.env.TEAM_FINES_BASE_YEAR, 10) || new Date().getFullYear();

  const response = await fetch(SOURCE_URL, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Failed to fetch source fines CSV: ${response.status} ${response.statusText}`);
  }

  const csvText = await response.text();
  const records = String(csvText || '')
    .split(/\r?\n/)
    .slice(1)
    .filter((row) => row.trim())
    .flatMap((row) => {
      const [team, curYear, year2, year3, year4] = row.split(',');
      const normalizedTeam = String(team || '').trim();
      if (!normalizedTeam) return [];

      return [curYear, year2, year3, year4]
        .map((amount, offset) => ({
          team: normalizedTeam,
          year: baseYear + offset,
          amount: toNumber(amount),
          notes: '',
        }))
        .filter((record) => record.amount !== 0);
    })
    .map((record) => ({
      ...record,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

  if (records.length === 0) {
    throw new Error('No team fine records were parsed from the source CSV');
  }

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db();
    const collection = db.collection('teamFines');

    await collection.deleteMany({ year: { $exists: false } });

    let upserted = 0;
    for (const record of records) {
      const result = await collection.updateOne(
        { team: record.team, year: record.year, notes: record.notes },
        {
          $set: {
            team: record.team,
            year: record.year,
            amount: record.amount,
            notes: record.notes,
            updatedAt: new Date(),
          },
          $setOnInsert: {
            createdAt: new Date(),
          },
        },
        { upsert: true }
      );

      if (result.upsertedCount > 0 || result.matchedCount > 0) {
        upserted += 1;
      }
    }

    console.log(`Seeded ${upserted} team fine records into teamFines using ${baseYear} as the current fine year.`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
