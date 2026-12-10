// src/lib/db-helpers.js
import clientPromise from './mongodb';
import { ObjectId } from 'mongodb';
import bcrypt from 'bcryptjs';

// Get the MongoDB database
async function getDatabase() {
  const client = await clientPromise;
  return client.db('bbb-league');
}

// Get the users collection
async function getUsersCollection() {
  const db = await getDatabase();
  return db.collection('users');
}

// Get all users
export async function getAllUsers() {
  console.log('Getting all users from MongoDB');
  const users = await getUsersCollection();
  const allUsers = await users.find({}).toArray();
  console.log(`Found ${allUsers.length} users in database`);
  return allUsers;
}

// Get user by ID
export async function getUserById(id) {
  console.log(`Looking up user by ID: ${id}`);
  const users = await getUsersCollection();
  const user = await users.findOne({ id });
  console.log(`User lookup by ID result: ${user ? 'Found user ' + user.username : 'User not found'}`);
  return user;
}

// Get user by username with case-insensitive search
export async function getUserByUsername(username) {
  if (!username) return null;
  
  console.log(`Looking up user by username: ${username}`);
  const users = await getUsersCollection();
  
  // Try case-insensitive search
  const user = await users.findOne({ 
    username: { $regex: new RegExp('^' + username + '$', 'i') } 
  });
  
  console.log(`User lookup result for '${username}': ${user ? 'Found user with ID ' + user.id : 'User not found'}`);
  return user;
}

// Update user password
export async function updateUserPassword(userId, hashedPassword, requireChange = true) {
  try {
    console.log(`Updating password for user ID: ${userId}`);
    const users = await getUsersCollection();
    
    const result = await users.updateOne(
      { id: userId },
      { 
        $set: { 
          password: hashedPassword,
          passwordChangeRequired: requireChange,
          passwordLastChanged: new Date().toISOString() 
        } 
      }
    );
    
    console.log(`Password update result: matchedCount=${result.matchedCount}, modifiedCount=${result.modifiedCount}`);
    
    if (result.matchedCount === 0) {
      console.log(`No user found with ID: ${userId}`);
      return { success: false, error: "User not found" };
    }
    
    return { success: true, persisted: true };
  } catch (error) {
    console.error('Error updating password:', error);
    return { success: false, error: error.message };
  }
}

// Add a new user
export async function addUser(newUser) {
  try {
    console.log(`Adding new user: ${newUser.username}`);
    const users = await getUsersCollection();
    
    // Check if username already exists
    const existing = await users.findOne({ 
      username: { $regex: new RegExp('^' + newUser.username + '$', 'i') } 
    });
    
    if (existing) {
      console.log(`Username already exists: ${newUser.username}`);
      return { success: false, error: "Username already exists" };
    }
    
    // Insert the new user
    const result = await users.insertOne(newUser);
    console.log(`New user added with ID: ${newUser.id}, MongoDB _id: ${result.insertedId}`);
    
    return { success: true, persisted: true, user: newUser };
  } catch (error) {
    console.error('Error adding user:', error);
    return { success: false, error: error.message };
  }
}

// Example: Add a new draft (add this if not present)
export async function addDraft(draft) {
  try {
    const db = await getDatabase();
    const drafts = db.collection('drafts');
    // Ensure blind is set (default to false)
    const draftWithBlind = { ...draft, blind: typeof draft.blind === 'boolean' ? draft.blind : false };
    const result = await drafts.insertOne(draftWithBlind);
    return { success: true, draft: draftWithBlind, insertedId: result.insertedId };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Example: Update draft (add this if not present)
export async function updateDraft(id, update) {
  try {
    const db = await getDatabase();
    const drafts = db.collection('drafts');
    // If blind is not set, don't overwrite it
    if (!Object.prototype.hasOwnProperty.call(update, 'blind')) {
      delete update.blind;
    }
    const result = await drafts.updateOne({ _id: id }, { $set: update });
    return { success: true, modifiedCount: result.modifiedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Add contract change
export async function addContractChange(change) {
  try {
    const db = await getDatabase();
    const changes = db.collection('contractChanges');
    const result = await changes.insertOne(change);
    return { success: true, change, insertedId: result.insertedId };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Get contract changes
export async function getContractChanges() {
  try {
    const db = await getDatabase();
    const changes = db.collection('contractChanges');
    const allChanges = await changes.find({}).toArray();
    return allChanges;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function getMediaFeedCollection() {
  const db = await getDatabase();
  const collection = db.collection('mediaFeedItems');
  await collection.createIndex({ sourceKey: 1 }, { unique: true });
  await collection.createIndex({ source: 1, timestamp: -1 });
  return collection;
}

async function getBankerFeedThreadsCollection() {
  const db = await getDatabase();
  const collection = db.collection('bankerFeedThreads');
  await collection.createIndex({ tweetKey: 1 }, { unique: true });
  await collection.createIndex({ parentSourceKey: 1, updatedAt: -1 });
  await collection.createIndex({ 'messages.userId': 1, 'messages.createdAt': -1 });
  await collection.createIndex({ updatedAt: -1 });
  return collection;
}

export async function getMediaFeedItems({ source, limit } = {}) {
  try {
    const collection = await getMediaFeedCollection();
    const now = new Date();
    const query = {
      // Only return items whose publishAt has passed (or have no publishAt)
      $or: [{ publishAt: { $exists: false } }, { publishAt: null }, { publishAt: { $lte: now } }],
    };
    if (source) {
      query.source = source;
    }

    let cursor = collection.find(query).sort({ timestamp: -1 });
    if (Number.isFinite(Number(limit)) && Number(limit) > 0) {
      cursor = cursor.limit(Number(limit));
    }

    return await cursor.toArray();
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function upsertMediaFeedItem(item) {
  try {
    if (!item?.sourceKey) {
      return { success: false, error: 'sourceKey is required' };
    }

    const collection = await getMediaFeedCollection();
    const result = await collection.updateOne(
      { sourceKey: item.sourceKey },
      {
        $setOnInsert: {
          ...item,
          createdAt: item.createdAt || new Date(),
        },
      },
      { upsert: true }
    );

    return {
      success: true,
      inserted: result.upsertedCount > 0,
      sourceKey: item.sourceKey,
    };
  } catch (error) {
    if (error?.code === 11000) {
      return { success: true, inserted: false, sourceKey: item?.sourceKey };
    }
    return { success: false, error: error.message };
  }
}

export async function getMediaFeedSyncState(syncKey) {
  try {
    const col = await getAppSettingsCollection();
    const doc = await col.findOne({ key: `mediaFeedSync:${syncKey}` });
    return { success: true, state: doc || null };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateMediaFeedSyncState(syncKey, state) {
  try {
    const col = await getAppSettingsCollection();
    const updateDoc = {
      ...state,
      updatedAt: new Date(),
    };

    await col.updateOne(
      { key: `mediaFeedSync:${syncKey}` },
      {
        $set: updateDoc,
        $setOnInsert: { key: `mediaFeedSync:${syncKey}`, createdAt: new Date() },
      },
      { upsert: true }
    );

    return { success: true, state: updateDoc };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function getAppSettingsCollection() {
  const db = await getDatabase();
  return db.collection('appSettings');
}

export async function getContractManagementSettings() {
  try {
    const col = await getAppSettingsCollection();
    const doc = await col.findOne({ key: 'contractManagement' });
    return {
      success: true,
      settings: {
        contractYearOverride: Number.isFinite(parseInt(doc?.contractYearOverride, 10))
          ? parseInt(doc.contractYearOverride, 10)
          : null,
        updatedAt: doc?.updatedAt || null,
        updatedBy: doc?.updatedBy || null,
      },
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateContractManagementSettings({ contractYearOverride, updatedBy }) {
  try {
    let normalizedOverride = null;
    if (contractYearOverride !== null && contractYearOverride !== undefined && contractYearOverride !== '') {
      normalizedOverride = parseInt(contractYearOverride, 10);
      if (!Number.isFinite(normalizedOverride)) {
        return { success: false, error: 'contractYearOverride must be a valid year or null' };
      }
    }

    const col = await getAppSettingsCollection();
    const updateDoc = {
      contractYearOverride: normalizedOverride,
      updatedAt: new Date(),
      updatedBy: updatedBy || null,
    };

    await col.updateOne(
      { key: 'contractManagement' },
      {
        $set: updateDoc,
        $setOnInsert: { key: 'contractManagement', createdAt: new Date() },
      },
      { upsert: true }
    );

    return {
      success: true,
      settings: updateDoc,
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getAssistantGMSettings() {
  try {
    const col = await getAppSettingsCollection();
    const doc = await col.findOne({ key: 'assistantGM' });
    const configuredModel = typeof doc?.model === 'string' ? doc.model.trim() : '';
    const model = configuredModel === 'gpt-5.4-mini' ? 'gpt-6.1-sol' : (configuredModel || 'gpt-6.1-sol');
    return {
      success: true,
      settings: {
        model,
        updatedAt: doc?.updatedAt || null,
        updatedBy: doc?.updatedBy || null,
      },
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateAssistantGMSettings({ model, updatedBy }) {
  try {
    const normalizedModel = typeof model === 'string' ? model.trim() : '';
    if (!normalizedModel) {
      return { success: false, error: 'model is required' };
    }
    if (normalizedModel === 'gpt-5.4-mini') {
      return { success: false, error: 'gpt-5.4-mini is deprecated; use gpt-6.1-sol instead' };
    }

    const col = await getAppSettingsCollection();
    const updateDoc = {
      model: normalizedModel,
      updatedAt: new Date(),
      updatedBy: updatedBy || null,
    };

    await col.updateOne(
      { key: 'assistantGM' },
      {
        $set: updateDoc,
        $setOnInsert: { key: 'assistantGM', createdAt: new Date() },
      },
      { upsert: true }
    );

    return {
      success: true,
      settings: updateDoc,
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Announcements helpers
async function getAnnouncementsCollection() {
  const db = await getDatabase();
  return db.collection('announcements');
}

export async function addAnnouncement({ message, link, startAt, endAt, createdBy }) {
  try {
    if (!message || !startAt || !endAt) {
      return { success: false, error: 'message, startAt, and endAt are required' };
    }
    const startDate = new Date(startAt);
    const endDate = new Date(endAt);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return { success: false, error: 'Invalid startAt or endAt datetime' };
    }
    const col = await getAnnouncementsCollection();
    const doc = {
      message: String(message),
      link: link ? String(link) : '',
      startAt: startDate,
      endAt: endDate,
      createdAt: new Date(),
      createdBy: createdBy || null,
    };
    const result = await col.insertOne(doc);
    return { success: true, insertedId: result.insertedId, announcement: { ...doc, _id: result.insertedId } };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getActiveAnnouncements(now = new Date()) {
  try {
    const col = await getAnnouncementsCollection();
    const list = await col
      .find({ startAt: { $lte: now }, endAt: { $gte: now } })
      .sort({ startAt: -1 })
      .toArray();
    return list;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getAllAnnouncements() {
  try {
    const col = await getAnnouncementsCollection();
    const list = await col.find({}).sort({ startAt: -1 }).toArray();
    return list;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateAnnouncement(id, { message, link, startAt, endAt }) {
  try {
    if (!id) return { success: false, error: 'id is required' };
    const _id = typeof id === 'string' ? new ObjectId(id) : id;
    const col = await getAnnouncementsCollection();
    const update = {};
    if (message !== undefined) update.message = String(message);
    if (link !== undefined) update.link = link ? String(link) : '';
    if (startAt !== undefined) {
      const d = new Date(startAt);
      if (isNaN(d.getTime())) return { success: false, error: 'Invalid startAt' };
      update.startAt = d;
    }
    if (endAt !== undefined) {
      const d = new Date(endAt);
      if (isNaN(d.getTime())) return { success: false, error: 'Invalid endAt' };
      update.endAt = d;
    }
    if (Object.keys(update).length === 0) {
      return { success: false, error: 'No fields to update' };
    }
    const result = await col.updateOne({ _id }, { $set: update });
    return { success: true, modifiedCount: result.modifiedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function deleteAnnouncement(id) {
  try {
    if (!id) return { success: false, error: 'id is required' };
    const _id = typeof id === 'string' ? new ObjectId(id) : id;
    const col = await getAnnouncementsCollection();
    const result = await col.deleteOne({ _id });
    return { success: true, deletedCount: result.deletedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Rule Changes helpers
async function getRuleChangesCollection() {
  const db = await getDatabase();
  return db.collection('ruleChanges');
}

export async function addRuleChange({ title, description, effectiveYear, createdBy }) {
  try {
    if (!title || !description || !effectiveYear) {
      return { success: false, error: 'title, description and effectiveYear are required' };
    }
    const year = parseInt(effectiveYear, 10);
    if (!Number.isFinite(year)) {
      return { success: false, error: 'effectiveYear must be a valid year' };
    }
    const col = await getRuleChangesCollection();
    const doc = {
      title: String(title),
      description: String(description),
      effectiveYear: year,
      createdAt: new Date(),
      createdBy: createdBy || null,
    };
    const result = await col.insertOne(doc);
    return { success: true, insertedId: result.insertedId, ruleChange: { ...doc, _id: result.insertedId } };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getAllRuleChanges() {
  try {
    const col = await getRuleChangesCollection();
    const list = await col.find({}).sort({ effectiveYear: 1, createdAt: -1 }).toArray();
    return list;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateRuleChange(id, { title, description, effectiveYear }) {
  try {
    if (!id) return { success: false, error: 'id is required' };
    const _id = typeof id === 'string' ? new ObjectId(id) : id;
    const col = await getRuleChangesCollection();
    const update = {};
    if (title !== undefined) update.title = String(title);
    if (description !== undefined) update.description = String(description);
    if (effectiveYear !== undefined) {
      const year = parseInt(effectiveYear, 10);
      if (!Number.isFinite(year)) return { success: false, error: 'Invalid effectiveYear' };
      update.effectiveYear = year;
    }
    if (Object.keys(update).length === 0) {
      return { success: false, error: 'No fields to update' };
    }
    const result = await col.updateOne({ _id }, { $set: update });
    return { success: true, modifiedCount: result.modifiedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function deleteRuleChange(id) {
  try {
    if (!id) return { success: false, error: 'id is required' };
    const _id = typeof id === 'string' ? new ObjectId(id) : id;
    const col = await getRuleChangesCollection();
    const result = await col.deleteOne({ _id });
    return { success: true, deletedCount: result.deletedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function normalizeTeamFineTeamName(team) {
  return String(team || '').trim();
}

function toTeamFineValue(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(/[$,]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

async function getTeamFinesCollection() {
  const db = await getDatabase();
  return db.collection('teamFines');
}

async function migrateLegacyTeamFines(collection) {
  const legacyFines = await collection.find({ year: { $exists: false } }).toArray();
  if (legacyFines.length === 0) return;

  const baseYear = new Date().getFullYear();
  const operations = legacyFines.flatMap((legacyFine) => (
    [legacyFine.curYear, legacyFine.year2, legacyFine.year3, legacyFine.year4]
      .map((amount, offset) => ({
        team: normalizeTeamFineTeamName(legacyFine.team),
        year: baseYear + offset,
        amount: toTeamFineValue(amount),
        notes: String(legacyFine.notes || '').trim(),
        createdAt: legacyFine.createdAt || new Date(),
        updatedAt: new Date(),
        createdBy: legacyFine.createdBy || null,
      }))
      .filter((fine) => fine.team && fine.amount !== 0)
  ));

  if (operations.length > 0) {
    await collection.insertMany(operations);
  }

  await collection.deleteMany({ _id: { $in: legacyFines.map((fine) => fine._id) } });
}

export async function addTeamFine({ team, year, amount, notes, createdBy }) {
  try {
    const normalizedTeam = normalizeTeamFineTeamName(team);
    if (!normalizedTeam) {
      return { success: false, error: 'team is required' };
    }

    const normalizedYear = Number.parseInt(year, 10);
    if (!Number.isFinite(normalizedYear) || normalizedYear < 2000) {
      return { success: false, error: 'year must be a valid year' };
    }

    const col = await getTeamFinesCollection();
    const doc = {
      team: normalizedTeam,
      year: normalizedYear,
      amount: toTeamFineValue(amount),
      notes: String(notes || '').trim(),
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: createdBy || null,
    };

    const result = await col.insertOne(doc);
    return { success: true, insertedId: result.insertedId, teamFine: { ...doc, _id: result.insertedId } };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getAllTeamFines() {
  try {
    const col = await getTeamFinesCollection();
    await migrateLegacyTeamFines(col);
    const list = await col.find({}).sort({ team: 1, year: 1, createdAt: -1 }).toArray();
    return list;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateTeamFine(id, { team, year, amount, notes }) {
  try {
    if (!id) return { success: false, error: 'id is required' };
    const _id = typeof id === 'string' ? new ObjectId(id) : id;
    const col = await getTeamFinesCollection();
    const update = {};

    if (team !== undefined) {
      const normalizedTeam = normalizeTeamFineTeamName(team);
      if (!normalizedTeam) return { success: false, error: 'team is required' };
      update.team = normalizedTeam;
    }
    if (year !== undefined) {
      const normalizedYear = Number.parseInt(year, 10);
      if (!Number.isFinite(normalizedYear) || normalizedYear < 2000) {
        return { success: false, error: 'year must be a valid year' };
      }
      update.year = normalizedYear;
    }
    if (amount !== undefined) update.amount = toTeamFineValue(amount);
    if (notes !== undefined) update.notes = String(notes || '').trim();

    if (Object.keys(update).length === 0) {
      return { success: false, error: 'No fields to update' };
    }

    update.updatedAt = new Date();

    const result = await col.updateOne({ _id }, { $set: update });
    return { success: true, modifiedCount: result.modifiedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function deleteTeamFine(id) {
  try {
    if (!id) return { success: false, error: 'id is required' };
    const _id = typeof id === 'string' ? new ObjectId(id) : id;
    const col = await getTeamFinesCollection();
    const result = await col.deleteOne({ _id });
    return { success: true, deletedCount: result.deletedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getBankerFeedThread(tweetKey) {
  try {
    if (!tweetKey) {
      return { success: false, error: 'tweetKey is required' };
    }

    const collection = await getBankerFeedThreadsCollection();
    const thread = await collection.findOne({ tweetKey });
    return { success: true, thread: thread || null };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function appendBankerFeedThreadMessages({
  tweetKey,
  parentSourceKey,
  parentSnapshot,
  aiParticipants,
  messages,
}) {
  try {
    if (!tweetKey) {
      return { success: false, error: 'tweetKey is required' };
    }

    const normalizedMessages = Array.isArray(messages) ? messages.filter(Boolean) : [];
    if (normalizedMessages.length === 0) {
      return { success: false, error: 'messages are required' };
    }

    const collection = await getBankerFeedThreadsCollection();
    await collection.updateOne(
      { tweetKey },
      {
        $set: {
          updatedAt: new Date(),
          parentSourceKey: parentSourceKey || null,
          parentSnapshot: parentSnapshot || null,
          aiParticipants: Array.isArray(aiParticipants) ? aiParticipants : [],
        },
        $setOnInsert: {
          createdAt: new Date(),
          tweetKey,
        },
        $push: {
          messages: {
            $each: normalizedMessages,
          },
        },
      },
      { upsert: true }
    );

    return { success: true, tweetKey };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getBankerFeedUserMessageTimestamps({ userId, since }) {
  try {
    if (!userId) {
      return { success: false, error: 'userId is required' };
    }

    const collection = await getBankerFeedThreadsCollection();
    const pipeline = [
      { $unwind: '$messages' },
      {
        $match: {
          'messages.authorType': 'user',
          'messages.userId': userId,
          ...(since ? { 'messages.createdAt': { $gte: since } } : {}),
        },
      },
      { $sort: { 'messages.createdAt': 1 } },
      { $project: { _id: 0, createdAt: '$messages.createdAt' } },
    ];

    const rows = await collection.aggregate(pipeline).toArray();
    return {
      success: true,
      timestamps: rows.map((row) => row.createdAt).filter(Boolean),
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getBankerFeedThreadCounts(tweetKeys = []) {
  try {
    const normalizedKeys = Array.from(new Set((Array.isArray(tweetKeys) ? tweetKeys : []).filter(Boolean)));
    if (normalizedKeys.length === 0) {
      return { success: true, counts: {} };
    }

    const collection = await getBankerFeedThreadsCollection();
    const rows = await collection.aggregate([
      { $match: { tweetKey: { $in: normalizedKeys } } },
      {
        $project: {
          _id: 0,
          tweetKey: 1,
          replyCount: { $size: { $ifNull: ['$messages', []] } },
        },
      },
    ]).toArray();

    const counts = normalizedKeys.reduce((accumulator, key) => {
      accumulator[key] = 0;
      return accumulator;
    }, {});

    rows.forEach((row) => {
      counts[row.tweetKey] = Number(row.replyCount || 0);
    });

    return { success: true, counts };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// ─── Trade Block ──────────────────────────────────────────────────────────────

async function getTradeBlockListingsCollection() {
  const db = await getDatabase();
  const col = db.collection('tradeBlockListings');
  await col.createIndex({ listingId: 1 }, { unique: true });
  await col.createIndex({ posterUsername: 1, status: 1 });
  await col.createIndex({ status: 1, createdAt: -1 });
  return col;
}

async function getTradeBlockOffersCollection() {
  const db = await getDatabase();
  const col = db.collection('tradeBlockOffers');
  await col.createIndex({ offerId: 1 }, { unique: true });
  await col.createIndex({ listingId: 1, status: 1, createdAt: 1 });
  await col.createIndex({ offererUsername: 1, status: 1 });
  return col;
}

export async function createTradeBlockListing(doc) {
  try {
    const col = await getTradeBlockListingsCollection();
    const result = await col.insertOne({ ...doc, createdAt: new Date(), updatedAt: new Date() });
    return { success: true, insertedId: result.insertedId };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getTradeBlockListings({ status, posterUsername, limit = 100 } = {}) {
  try {
    const col = await getTradeBlockListingsCollection();
    const query = {};
    if (status) query.status = Array.isArray(status) ? { $in: status } : status;
    if (posterUsername) query.posterUsername = posterUsername;
    const docs = await col.find(query).sort({ createdAt: -1 }).limit(limit).toArray();
    return docs;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getTradeBlockListingById(listingId) {
  try {
    const col = await getTradeBlockListingsCollection();
    const doc = await col.findOne({ listingId });
    return doc || null;
  } catch (error) {
    return null;
  }
}

export async function updateTradeBlockListing(listingId, update) {
  try {
    const col = await getTradeBlockListingsCollection();
    const result = await col.updateOne(
      { listingId },
      { $set: { ...update, updatedAt: new Date() } }
    );
    return { success: true, modifiedCount: result.modifiedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function deleteTradeBlockListing(listingId) {
  try {
    const col = await getTradeBlockListingsCollection();
    const offerCol = await getTradeBlockOffersCollection();
    await offerCol.deleteMany({ listingId });
    const result = await col.deleteOne({ listingId });
    return { success: true, deletedCount: result.deletedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function createTradeBlockOffer(doc) {
  try {
    const col = await getTradeBlockOffersCollection();
    const result = await col.insertOne({ ...doc, createdAt: new Date(), updatedAt: new Date() });
    return { success: true, insertedId: result.insertedId };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getTradeBlockOffers(listingId) {
  try {
    const col = await getTradeBlockOffersCollection();
    const docs = await col.find({ listingId }).sort({ createdAt: 1 }).toArray();
    return docs;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Bulk fetch offers for multiple listings in a single DB query.
// Returns a map of { [listingId]: offer[] }
export async function getTradeBlockOffersForListings(listingIds) {
  try {
    if (!listingIds || listingIds.length === 0) return {};
    const col = await getTradeBlockOffersCollection();
    const docs = await col.find({ listingId: { $in: listingIds } }).sort({ createdAt: 1 }).toArray();
    return docs.reduce((acc, doc) => {
      if (!acc[doc.listingId]) acc[doc.listingId] = [];
      acc[doc.listingId].push(doc);
      return acc;
    }, {});
  } catch (error) {
    return {};
  }
}

export async function getTradeBlockOfferById(offerId) {
  try {
    const col = await getTradeBlockOffersCollection();
    return await col.findOne({ offerId }) || null;
  } catch (error) {
    return null;
  }
}

export async function updateTradeBlockOffer(offerId, update) {
  try {
    const col = await getTradeBlockOffersCollection();
    const result = await col.updateOne(
      { offerId },
      { $set: { ...update, updatedAt: new Date() } }
    );
    return { success: true, modifiedCount: result.modifiedCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getTradeBlockSettings() {
  try {
    const col = await getAppSettingsCollection();
    const doc = await col.findOne({ key: 'trade-block-settings' });
    return doc || {
      maxActivePostingsPerUser: 3,
      autoArchiveDays: 30,
      newPostingsEnabled: true,
      auctionModeEnabled: true,
      straightTradeModeEnabled: true,
      mediaFeedEnabled: true,
      defaultCountdownDays: 3,
      minCountdownDays: 1,
      maxCountdownDays: 10,
      mediaIntensityLow: 2000,
      mediaIntensityMid: 4000,
      mediaIntensityHigh: 6000,
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateTradeBlockSettings(settings) {
  try {
    const col = await getAppSettingsCollection();
    await col.updateOne(
      { key: 'trade-block-settings' },
      { $set: { ...settings, key: 'trade-block-settings', updatedAt: new Date() } },
      { upsert: true }
    );
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function normalizeSeasonSimulatorSettings(settings = {}) {
  const simulations = Number(settings?.simulations);
  const boomBustStdDev = Number(settings?.boomBustStdDev);
  const shortInjuryChance = Number(settings?.shortInjuryChance);
  const longInjuryChance = Number(settings?.longInjuryChance);

  return {
    simulations: Number.isFinite(simulations) ? Math.min(5000, Math.max(1, Math.floor(simulations))) : 250,
    boomBustStdDev: Number.isFinite(boomBustStdDev) ? Math.min(1, Math.max(0, boomBustStdDev)) : 0.18,
    shortInjuryChance: Number.isFinite(shortInjuryChance) ? Math.min(1, Math.max(0, shortInjuryChance)) : 0.05,
    longInjuryChance: Number.isFinite(longInjuryChance) ? Math.min(1, Math.max(0, longInjuryChance)) : 0.01,
  };
}

export async function getSeasonSimulatorSettings() {
  try {
    const col = await getAppSettingsCollection();
    const doc = await col.findOne({ key: 'season-simulator-settings' });
    return {
      success: true,
      settings: normalizeSeasonSimulatorSettings(doc || {}),
      updatedAt: doc?.updatedAt || null,
      updatedBy: doc?.updatedBy || null,
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function updateSeasonSimulatorSettings(settings, updatedBy) {
  try {
    const normalized = normalizeSeasonSimulatorSettings(settings);
    const col = await getAppSettingsCollection();
    const updateDoc = {
      ...normalized,
      updatedAt: new Date(),
      updatedBy: updatedBy || null,
    };

    await col.updateOne(
      { key: 'season-simulator-settings' },
      {
        $set: updateDoc,
        $setOnInsert: { key: 'season-simulator-settings', createdAt: new Date() },
      },
      { upsert: true }
    );

    return { success: true, settings: updateDoc };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function autoWithdrawOffersForLostAssets(listingId, offererUsername, lostPlayerIds) {
  try {
    if (!lostPlayerIds || lostPlayerIds.length === 0) return { success: true, withdrawn: 0 };
    const col = await getTradeBlockOffersCollection();
    const openOffers = await col.find({
      listingId,
      offererUsername,
      status: 'pending',
    }).toArray();

    let withdrawn = 0;
    for (const offer of openOffers) {
      const hasLostAsset = (offer.assets || []).some(
        (a) => a.assetType === 'player' && lostPlayerIds.includes(String(a.playerId))
      );
      if (hasLostAsset) {
        await col.updateOne(
          { offerId: offer.offerId },
          { $set: { status: 'withdrawn', withdrawReason: 'asset_departed', updatedAt: new Date() } }
        );
        withdrawn++;
      }
    }
    return { success: true, withdrawn };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// ─── Notifications ─────────────────────────────────────────────────────────

async function getNotificationsCollection() {
  const db = await getDatabase();
  return db.collection('notifications');
}

export async function createNotificationRecord({ userId, title, message, link = null, type = 'system', dedupeKey = null }) {
  try {
    const col = await getNotificationsCollection();
    if (dedupeKey) {
      const existing = await col.findOne({ userId, dedupeKey });
      if (existing) {
        return { success: true, skipped: true, notificationId: existing._id.toString() };
      }
    }

    const doc = {
      userId,
      title,
      message,
      link,
      type,
      dedupeKey,
      read: false,
      pushed: false,
      createdAt: new Date(),
    };
    const result = await col.insertOne(doc);
    return { success: true, notificationId: result.insertedId.toString() };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function markNotificationPushed(notificationId) {
  try {
    const col = await getNotificationsCollection();
    await col.updateOne({ _id: new ObjectId(notificationId) }, { $set: { pushed: true } });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getNotificationsForUser(userId, { limit = 50 } = {}) {
  try {
    const col = await getNotificationsCollection();
    const docs = await col
      .find({ userId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs;
  } catch (error) {
    return [];
  }
}

export async function getUnreadNotificationCount(userId) {
  try {
    const col = await getNotificationsCollection();
    return await col.countDocuments({ userId, read: false });
  } catch (error) {
    return 0;
  }
}

export async function markNotificationRead(notificationId, userId) {
  try {
    const col = await getNotificationsCollection();
    await col.updateOne(
      { _id: new ObjectId(notificationId), userId },
      { $set: { read: true } }
    );
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function markAllNotificationsRead(userId) {
  try {
    const col = await getNotificationsCollection();
    await col.updateMany({ userId, read: false }, { $set: { read: true } });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function deleteNotification(notificationId, userId) {
  try {
    const col = await getNotificationsCollection();
    await col.deleteOne({ _id: new ObjectId(notificationId), userId });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// ─── Push Subscriptions ────────────────────────────────────────────────────

async function getPushSubscriptionsCollection() {
  const db = await getDatabase();
  return db.collection('pushSubscriptions');
}

export async function savePushSubscription(userId, subscription) {
  try {
    const col = await getPushSubscriptionsCollection();
    await col.updateOne(
      { userId, 'subscription.endpoint': subscription.endpoint },
      { $set: { userId, subscription, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function removePushSubscription(userId, endpoint) {
  try {
    const col = await getPushSubscriptionsCollection();
    await col.deleteOne({ userId, 'subscription.endpoint': endpoint });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function getPushSubscriptionsForUser(userId) {
  try {
    const col = await getPushSubscriptionsCollection();
    const docs = await col.find({ userId }).toArray();
    return docs.map(d => d.subscription);
  } catch (error) {
    return [];
  }
}

// Returns lightweight device records for display: endpoint + timestamps (no keys).
export async function getDevicesForUser(userId) {
  try {
    const col = await getPushSubscriptionsCollection();
    const docs = await col.find({ userId }).sort({ createdAt: -1 }).toArray();
    return docs.map(d => ({
      endpoint: d.subscription?.endpoint || '',
      createdAt: d.createdAt || null,
      updatedAt: d.updatedAt || null,
    }));
  } catch (error) {
    return [];
  }
}

export async function getAllPushSubscriptions() {
  try {
    const col = await getPushSubscriptionsCollection();
    const docs = await col.find({}).toArray();
    return docs.map(d => ({ userId: d.userId, subscription: d.subscription }));
  } catch (error) {
    return [];
  }
}

// Notification preferences — stored on the users collection under notificationPreferences field.
// Each key maps to a boolean; absent keys default to true (enabled).

export async function getNotificationPreferences(username) {
  try {
    const users = await getUsersCollection();
    const user = await users.findOne(
      { username: { $regex: new RegExp('^' + username + '$', 'i') } },
      { projection: { notificationPreferences: 1 } }
    );
    return user?.notificationPreferences ?? {};
  } catch (error) {
    return {};
  }
}

export async function updateNotificationPreferences(username, preferences) {
  try {
    const users = await getUsersCollection();
    const result = await users.updateOne(
      { username: { $regex: new RegExp('^' + username + '$', 'i') } },
      { $set: { notificationPreferences: preferences } }

    );
    if (result.matchedCount === 0) return { success: false, error: 'User not found' };
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// ─── ESPN Projection Cache ─────────────────────────────────────────────────

async function getEspnProjectionCacheCollection() {
  const db = await getDatabase();
  const collection = db.collection('espnProjectionCache');
  await collection.createIndex({ season: 1, week: 1 }, { unique: true });
  return collection;
}

export async function getCachedWeekProjections(season, week) {
  try {
    const col = await getEspnProjectionCacheCollection();
    const doc = await col.findOne({ season: Number(season), week: Number(week) });
    if (!doc) return null;
    if (doc.expiresAt < Date.now()) return null;
    return doc;
  } catch (error) {
    return null;
  }
}

export async function setCachedWeekProjections(season, week, players) {
  try {
    const now = Date.now();
    const col = await getEspnProjectionCacheCollection();
    await col.updateOne(
      { season: Number(season), week: Number(week) },
      {
        $set: {
          season: Number(season),
          week: Number(week),
          players,
          fetchedAt: now,
          expiresAt: now + 6 * 60 * 60 * 1000,
        },
      },
      { upsert: true }
    );
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// ─── Dead Cap Acceleration ───────────────────────────────────────────────

async function getDeadCapAccelerationsCollection() {
  const db = await getDatabase();
  const collection = db.collection('deadCapAccelerations');
  await collection.createIndex(
    { team: 1, electionSeason: 1, targetSeason: 1 },
    { unique: true, name: 'team_election_target_unique' }
  );
  await collection.createIndex({ team: 1, status: 1 }, { name: 'team_status' });
  return collection;
}

export async function getDeadCapAccelerations({ team } = {}) {
  try {
    const col = await getDeadCapAccelerationsCollection();
    const query = team ? { team: { $regex: `^${String(team).replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}$`, $options: 'i' } } : {};
    const rows = await col.find(query).sort({ team: 1, electionSeason: 1, targetSeason: 1 }).toArray();
    return { success: true, rows };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function upsertDeadCapAcceleration({
  team,
  electionSeason,
  targetSeason,
  targetOffset,
  eligibleAmount,
  acceleratedAmount,
  penaltyAmount,
  debitSeason,
  creditSeason,
  status = 'active',
  updatedBy,
}) {
  try {
    const col = await getDeadCapAccelerationsCollection();
    const now = new Date();
    const query = { team: String(team).trim(), electionSeason: Number(electionSeason), targetSeason: Number(targetSeason) };
    const existing = await col.findOne(query);

    const updateDoc = {
      team: String(team).trim(),
      electionSeason: Number(electionSeason),
      targetSeason: Number(targetSeason),
      targetOffset: Number(targetOffset),
      eligibleAmount: Number(eligibleAmount) || 0,
      acceleratedAmount: Number(acceleratedAmount) || 0,
      penaltyAmount: Number(penaltyAmount) || 0,
      debitSeason: Number(debitSeason),
      creditSeason: Number(creditSeason),
      status,
      updatedAt: now,
      updatedBy: String(updatedBy || '').trim() || null,
    };

    await col.updateOne(
      query,
      {
        $set: updateDoc,
        $setOnInsert: { createdAt: now, createdBy: String(updatedBy || '').trim() || null },
      },
      { upsert: true }
    );

    const db = await getDatabase();
    await db.collection('deadCapAccelerationHistory').insertOne({
      ...updateDoc,
      previousAcceleratedAmount: Number(existing?.acceleratedAmount) || 0,
      changedAt: now,
      changedBy: String(updatedBy || '').trim() || null,
    });

    const row = await col.findOne(query);
    return { success: true, row };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function deleteDeadCapAcceleration({ team, electionSeason, targetSeason, updatedBy }) {
  try {
    const col = await getDeadCapAccelerationsCollection();
    const query = {
      team: String(team).trim(),
      electionSeason: Number(electionSeason),
      targetSeason: Number(targetSeason),
    };
    const existing = await col.findOne(query);
    if (!existing) return { success: true, deletedCount: 0 };

    await col.deleteOne(query);
    const db = await getDatabase();
    await db.collection('deadCapAccelerationHistory').insertOne({
      ...existing,
      status: 'deleted',
      acceleratedAmount: 0,
      penaltyAmount: 0,
      changedAt: new Date(),
      changedBy: String(updatedBy || '').trim() || null,
    });
    return { success: true, deletedCount: 1 };
  } catch (error) {
    return { success: false, error: error.message };
  }
}