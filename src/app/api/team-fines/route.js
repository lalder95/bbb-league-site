import { NextResponse } from 'next/server';
import { getAllTeamFines } from '@/lib/db-helpers';

export async function GET() {
  try {
    const list = await getAllTeamFines();
    if (!Array.isArray(list)) {
      return NextResponse.json({ error: list?.error || 'Failed to fetch' }, { status: 500 });
    }

    const teamFines = list.map((entry) => ({
      ...entry,
      _id: entry._id?.toString?.() || entry._id,
      createdAt: entry.createdAt instanceof Date ? entry.createdAt.toISOString() : entry.createdAt,
      updatedAt: entry.updatedAt instanceof Date ? entry.updatedAt.toISOString() : entry.updatedAt,
    }));

    return NextResponse.json({ teamFines });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
