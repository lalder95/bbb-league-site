import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '../../auth/[...nextauth]/route';
import { addTeamFine, getAllTeamFines } from '@/lib/db-helpers';

function isAuthorizedSession(session) {
  return !!(session && session.user && session.user.role === 'admin');
}

export async function GET() {
  try {
    let session;
    try { session = await getServerSession(authOptions); } catch {}

    if (!isAuthorizedSession(session) && process.env.NODE_ENV !== 'development') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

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

export async function POST(request) {
  try {
    let session;
    try { session = await getServerSession(authOptions); } catch {}

    const isAuthorized = isAuthorizedSession(session) || process.env.NODE_ENV === 'development';
    if (!isAuthorized) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { team, year, amount, notes } = body || {};

    const result = await addTeamFine({
      team,
      year,
      amount,
      notes,
      createdBy: session?.user?.id || null,
    });

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      teamFine: {
        ...result.teamFine,
        _id: result.insertedId?.toString?.() || result.insertedId,
        createdAt: result.teamFine.createdAt.toISOString(),
        updatedAt: result.teamFine.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
