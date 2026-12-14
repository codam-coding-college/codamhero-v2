import { PrismaClient, Location, CursusUser, ProjectUser, User, Cursus, Project } from "@prisma/client";
import { INTRA_PISCINE_ASSISTANT_GROUP_ID } from './env';
import { DISCO_PISCINE_CURSUS_IDS, PISCINE_CURSUS_IDS, REGULAR_CURSUS_IDS } from "./intra/cursus";
import { IntraUser } from "./intra/oauth";
import NodeCache from "node-cache";
import { Request } from "express";
import { prisma } from "./handlers/db";

const cursusCache = new NodeCache();
const PISCINE_MIN_USER_COUNT = 40;
const DISCO_PISCINE_MIN_USER_COUNT = 5;

const months = [
	'january',
	'february',
	'march',
	'april',
	'may',
	'june',
	'july',
	'august',
	'september',
	'october',
	'november',
	'december',
];

export const monthToNumber = (month: string): number => {
	if (!month) {
		return 0;
	}

	return months.indexOf(month.toLowerCase()) + 1;
};

export const numberToMonth = (month: number): string => {
	if (month < 1 || month > 12) {
		return '';
	}

	return months[month - 1];
};

export const formatSeconds = (seconds: number): string => {
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	return `${hours.toString().padStart(2, '0')}h${minutes.toString().padStart(2, '0')}`;
};

// Returns the ISO week of the date.
// Modified from: https://weeknumber.com/how-to/javascript
export const getISOWeekNumber = function(date: Date): number {
	const newDate = new Date(date.getTime());
	newDate.setHours(0, 0, 0, 0);
	// Thursday in current week decides the year.
	newDate.setDate(date.getDate() + 3 - (date.getDay() + 6) % 7);
	// January 4 is always in week 1.
	var week1 = new Date(newDate.getFullYear(), 0, 4);
	// Adjust to Thursday in week 1 and count number of weeks from date to week1.
	return 1 + Math.round(((newDate.getTime() - week1.getTime()) / 86400000 - 3 + (week1.getDay() + 6) % 7) / 7);
};

export const orderUsersByPool = function<T extends { pool_year: string | null; pool_month: string | null }>(users: T[]): T[] {
	return users.sort((a, b) => {
		if (!a.pool_year || !b.pool_year || !a.pool_month || !b.pool_month) {
			return 0;
		}
		const pool_year_num_a = parseInt(a.pool_year);
		const pool_year_num_b = parseInt(b.pool_year);
		const pool_month_num_a = monthToNumber(a.pool_month);
		const pool_month_num_b = monthToNumber(b.pool_month);
		if (pool_year_num_a !== pool_year_num_b) {
			return pool_year_num_b - pool_year_num_a;
		}
		return pool_month_num_b - pool_month_num_a;
	});
};

export interface SelectionPiscine {
	year: number;
	month: string;
	user_count: number;
};

export interface DiscoPiscine {
	cursus: Cursus; // Cursus object for the discovery piscine
	year: number;
	week: number;
	end_ats: Date[];
	user_count: number;
};

export interface Cohort {
	year: number;
	user_count: number;
	user_count_active: number;
};

export const getLatestSelectionPiscine = async function(prisma: PrismaClient): Promise<SelectionPiscine | null> {
	const piscines = await getAllSelectionPiscines(prisma);
	return piscines[0] || null;
};

export const getAllSelectionPiscines = async function(prisma: PrismaClient, limitToCurrentYear: boolean = false): Promise<SelectionPiscine[]> {
	// If the data is already in the cache, return it
	const cachedData = cursusCache.get('allPiscines');
	if (cachedData) {
		if (limitToCurrentYear) {
			const currentYear = new Date().getFullYear();
			return (cachedData as SelectionPiscine[]).filter((p) => p.year === currentYear);
		}
		return cachedData as SelectionPiscine[];
	}

	// Find all possible piscines with over PISCINE_MIN_USER_COUNT users
	let piscines_users = await prisma.user.groupBy({
		by: ['pool_year', 'pool_month'],
		_count: {
			id: true,
		},
		where: {
			kind: {
				not: 'admin',
			},
			cursus_users: {
				some: {
					OR: [
						{
							cursus_id: 4 // deprecated Piscine C
						},
						{
							cursus_id: 9 // new C Piscine (Selection Piscine)
						},
					],
				},
			},
		},
	});

	// Order piscines_users by pool_year, then by pool_month
	// using monthToNumber(pool_month) and parseInt(pool_year)
	piscines_users = orderUsersByPool(piscines_users);

	// Create piscines array from the grouped data
	const piscines: SelectionPiscine[] = piscines_users.flatMap((p) => {
		// Do not include empty pool_month or pool_year
		if (!p.pool_year || !p.pool_month) {
			return [];
		}
		// Do not include piscines smaller than 60 users
		if (p._count.id < PISCINE_MIN_USER_COUNT) {
			return [];
		}
		return {
			year: parseInt(p.pool_year),
			year_num: parseInt(p.pool_year),
			month: p.pool_month,
			month_num: monthToNumber(p.pool_month),
			user_count: p._count.id,
		};
	});

	// Cache the result for 5 minutes
	cursusCache.set('allPiscines', piscines, 300);
	if (limitToCurrentYear) {
		const currentYear = new Date().getFullYear();
		return (piscines as SelectionPiscine[]).filter((p) => p.year === currentYear);
	}
	return piscines;
};

export const shortenDiscoPiscineCursusName = function(cursusName: string): string {
	return cursusName.split(' - ')[1];
}

export const getLatestDiscoPiscine = async function(prisma: PrismaClient): Promise<DiscoPiscine | null> {
	const discoPiscines = await getAllDiscoPiscines(prisma);
	return discoPiscines[0] || null;
};

export const getAllDiscoPiscines = async function(prisma: PrismaClient, limitToCurrentYear: boolean = false): Promise<DiscoPiscine[]> {
	// If the data is already in the cache, return it
	const cachedData = cursusCache.get('allDiscoPiscines');
	if (cachedData) {
		if (limitToCurrentYear) {
			const currentYear = new Date().getFullYear();
			return (cachedData as DiscoPiscine[]).filter((p) => p.year === currentYear);
		}
		return cachedData as DiscoPiscine[];
	}

	// Find all possible discovery piscines with over DISCO_PISCINE_MIN_USER_COUNT users
	// Assume all discovery piscines end at the exact same time.
	// We look at end_at instead of begin_at as some latecomers might have a different begin_at.
	const disco_piscines_cursus_users = await prisma.cursusUser.groupBy({
		by: ['cursus_id', 'end_at'],
		_count: {
			id: true,
		},
		orderBy: [
			{ end_at: 'desc' },
		],
		where: {
			cursus_id: {
				in: DISCO_PISCINE_CURSUS_IDS, // All discovery piscine cursus ids
			},
			end_at: {
				not: null, // Only include cursus_users that have an end date set
			},
			NOT: {
				user: {
					kind: "admin",
				},
			},
		},
	});

	// Create disco piscines array from the grouped data
	const discoPiscines: DiscoPiscine[] = [];
	for (const p of disco_piscines_cursus_users) {
		// Do not include empty end_at
		if (!p.end_at) {
			return [];
		}
		// Assume all discovery piscines last 1 week, so we can calculate the week number
		const endDate = new Date(p.end_at);
		const beginDate = new Date(endDate.getTime() - (7 * 24 * 60 * 60 * 1000)); // 1 week before end_at
		const year = beginDate.getFullYear();
		const weekNumber = getISOWeekNumber(beginDate);
		// If a disco piscine for this cursus_id, year and week already exists, just add the user count and end_at
		const existingPiscine = discoPiscines.find((dp) => dp.cursus.id == p.cursus_id && dp.year === year && dp.week === weekNumber);
		if (existingPiscine) {
			existingPiscine.user_count += p._count.id;
			existingPiscine.end_ats.push(endDate);
			continue;
		}

		// Fetch cursus object for the discovery piscine
		const cursus = await prisma.cursus.findUnique({
			where: {
				id: p.cursus_id,
			},
		});
		if (!cursus) {
			console.error(`Cursus ${p.cursus_id} not found in database for Discovery Piscine ${year}, week ${weekNumber}`);
			continue;
		}

		discoPiscines.push({
			cursus: cursus,
			year: year,
			week: weekNumber,
			end_ats: [endDate],
			user_count: p._count.id,
		});
	}

	// Remove disco piscines with less than DISCO_PISCINE_MIN_USER_COUNT users
	const filteredDiscoPiscines = discoPiscines.filter((dp) => dp.user_count >= DISCO_PISCINE_MIN_USER_COUNT);

	// Cache the result for 5 minutes
	cursusCache.set('allDiscoPiscines', filteredDiscoPiscines, 300);
	if (limitToCurrentYear) {
		const currentYear = new Date().getFullYear();
		return (filteredDiscoPiscines as DiscoPiscine[]).filter((p) => p.year === currentYear);
	}
	return filteredDiscoPiscines;
};

export const getLatestCohort = async function(prisma: PrismaClient): Promise<Cohort | null> {
	const cohorts = await getAllCohorts(prisma);
	return cohorts[0] || null;
};

export const getAllCohorts = async function(prisma: PrismaClient): Promise<Cohort[]> {
	// If the data is already in the cache, return it
	const cachedData = cursusCache.get('allCohorts');
	if (cachedData) {
		return cachedData as Cohort[];
	}
	// Find all possible 42cursus and deprecated 42 cursus begin_ats
	const cursusUsers = await prisma.cursusUser.findMany({
		where: {
			cursus_id: 21,
			NOT: {
				user: {
					kind: "admin",
				},
			},
		},
		select: {
			begin_at: true,
			end_at: true,
			user: {
				select: {
					alumnized_at: true,
				},
			},
		},
	});
	const cohorts: Cohort[] = [];
	for (const cursusUser of cursusUsers) {
		const year_num = cursusUser.begin_at.getFullYear();
		const existingCohort = cohorts.find((c) => c.year === year_num);
		const activeCursus = cursusUser.end_at === null || cursusUser.end_at > new Date();
		if (existingCohort) {
			existingCohort.user_count++;
			if (activeCursus && !cursusUser.user.alumnized_at) {
				existingCohort.user_count_active++;
			}
		}
		else {
			cohorts.push({
				year: year_num,
				user_count: 1,
				user_count_active: activeCursus && !cursusUser.user.alumnized_at ? 1 : 0,
			});
		}
	}

	// Sort the cohorts by year in descending order
	cohorts.sort((a, b) => b.year - a.year);

	// Cache the result for 5 minutes
	cursusCache.set('allCohorts', cohorts, 300);
	return cohorts;
};

/**
 * Calculate the amount of seconds spent behind a computer between two dates
 * @param locations Locations from the database
 * @param lowerBound A date object representing the lower bound
 * @param upperBound A date object representing the upper bound
 * @returns The amount of seconds spent behind a computer as an integer
 */
export const getTimeSpentBehindComputer = function(locations: Location[], lowerBound: Date, upperBound: Date): number {
	// Filter locations based on their begin_at and end_at. Allow overflow of locations outside the bounds.
	const filtered = locations.filter((l) => {
		return (l.begin_at >= lowerBound && l.begin_at <= upperBound) ||
			(l.end_at && l.end_at >= lowerBound && l.end_at <= upperBound);
	});
	// Truncate to the bounds per location rather than writing back onto it: callers pass the
	// same array for several bounds in a row, and mutating it corrupted every later call.
	return filtered.reduce((acc, l) => {
		const begin = Math.max(l.begin_at.getTime(), lowerBound.getTime());
		const end = l.end_at ? Math.min(l.end_at.getTime(), upperBound.getTime()) : Date.now();
		return acc + (end - begin) / 1000;
	}, 0);
};

export const getPiscineProjects = async function(prisma: PrismaClient, piscineProjectIdsOrdered: number[]): Promise<Project[]> {
	// Fetch all projects for the piscine
	const projects = await prisma.project.findMany({
		where: {
			id: {
				in: piscineProjectIdsOrdered,
			},
		},
	});

	// Order projects based on the order of project ids defined in piscineProjectIdsOrdered
	projects.sort((a, b) => {
		return piscineProjectIdsOrdered.indexOf(a.id) - piscineProjectIdsOrdered.indexOf(b.id);
	});

	return projects;
};

export const getCommonCoreProjects = async function(prisma: PrismaClient, commonCoreProjectIdsOrdered: number[]): Promise<Project[]> {
	// Fetch all projects for the Common Core (cursus 21 or the old 42 cursus, filtered by the project ids defined in commonCoreProjectIdsOrdered)
	const projects = await prisma.project.findMany({
		where: {
			// cursus_id: 21,
			id: {
				in: commonCoreProjectIdsOrdered,
			},
		},
		// orderBy: {
		// 	difficulty: 'asc', // First order by difficulty in ascending order
		// },
	});

	// Order projects based on the order of project ids defined in commonCoreProjectIdsOrdered
	projects.sort((a, b) => {
		return commonCoreProjectIdsOrdered.indexOf(a.id) - commonCoreProjectIdsOrdered.indexOf(b.id);
	});

	return projects;
};

export const isSelectionPiscineDropout = function(cursusUser: CursusUser): boolean {
	const now = new Date();
	if (!(PISCINE_CURSUS_IDS.includes(cursusUser.cursus_id))) {
		return false;
	}
	if (cursusUser.end_at == null || cursusUser.end_at > now) {
		return false;
	}
	// Calculate usual piscine end date (25 days after begin_at)
	// Allow 3 days of inaccuracy for late-starters
	// Last 3 days of piscine are not counted this way, but let's pretend that's fine
	const precision = 3 * 24 * 60 * 60 * 1000;
	const usualPiscineEnd = new Date(new Date(cursusUser.begin_at).getTime() + (25 ) * 24 * 60 * 60 * 1000);
	return cursusUser.end_at.getTime() + precision < usualPiscineEnd.getTime();
};

export const isDiscoPiscineDropout = function(cursusUser: CursusUser): boolean {
	const now = new Date();
	if (!(DISCO_PISCINE_CURSUS_IDS.includes(cursusUser.cursus_id))) {
		return false;
	}
	if (cursusUser.end_at == null || cursusUser.end_at > now) {
		return false;
	}
	// Calculate usual Disco Piscine end date (5 days after begin_at, as long as begin_at is on a Monday)
	const precision = 1 * 24 * 60 * 60 * 1000; // Allow 1 day of inaccuracy for late-starters
	const beginDate = new Date(cursusUser.begin_at);
	const dayOfWeek = beginDate.getDay(); // 0 (Sunday) to 6 (Saturday)
	if (dayOfWeek !== 1) { // Not a Monday
		return false; // Cannot determine dropout status for non-Monday starters since we cannot assume the Disco Piscine lasts 5 days then, assume not a dropout
	}
	const usualPiscineEnd = new Date(beginDate.getTime() + (5 * 24 * 60 * 60 * 1000));
	return cursusUser.end_at.getTime() + precision < usualPiscineEnd.getTime();
};

export const isCoreDropout = function(cursusUser: CursusUser, user: IntraUser | User): boolean {
	const now = new Date();
	if (cursusUser.cursus_id !== 21) {
		return false;
	}
	if (cursusUser.end_at && cursusUser.end_at < now && !user.alumnized_at) {
		return true;
	}
	return false;
};

export const isStudentOrStaff = async function(intraUser: IntraUser | User): Promise<boolean> {
	// If the user account is of kind "admin", let them continue
	if (intraUser.kind === 'admin') {
		return true;
	}
	// If the student has an ongoing 42cursus, let them continue
	const userId = intraUser.id;
	const cursusUser = await prisma.cursusUser.findFirst({
		where: {
			user_id: userId,
			cursus_id: 21,
			end_at: null,
		},
	});
	return (cursusUser !== null);
};

export const isCatOrStaff = async function(intraUser: IntraUser | User): Promise<boolean> {
	// If the user account is of kind "admin", let them continue
	if (intraUser.kind === 'admin') {
		return true;
	}
	// If the student is in the C.A.T. (piscine assistants) group, let them continue
	const userId = intraUser.id;
	const catGroupUser = await prisma.groupUser.findMany({
		where: {
			user_id: userId,
			group_id: INTRA_PISCINE_ASSISTANT_GROUP_ID,
		},
	});
	return (catGroupUser.length > 0);
};

export const hasLimitedPiscineHistoryAccess = function(intraUser: IntraUser | User): boolean {
	if ((intraUser as IntraUser)?.kind === 'admin') {
		return false;
	}
	return true;
};

export const hasPiscineHistoryAccess = function(intraUser: IntraUser | User, year: number): boolean {
	if ((intraUser as IntraUser)?.kind === 'admin') {
		return true;
	}
	const now = new Date();
	if (year != now.getFullYear()) {
		return false;
	}
	return true;
};

export const formatDate = function(date: Date): string {
	// YYYY-MM-DD HH:MM:SS
	if (!date) {
		return '';
	}
	const year = date.getFullYear();
	const month = (date.getMonth() + 1).toString().padStart(2, '0');
	const day = date.getDate().toString().padStart(2, '0');
	const hours = date.getHours().toString().padStart(2, '0');
	const minutes = date.getMinutes().toString().padStart(2, '0');
	const seconds = date.getSeconds().toString().padStart(2, '0');
	return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
};

export const projectStatusToString = function(projectUser: ProjectUser, useNbsp: boolean = true): string {
	if (projectUser.marked_at) {
		return (projectUser.final_mark! > 0 ? projectUser.final_mark!.toString() : '0');
	}
	switch (projectUser.status) {
		case 'searching_a_group':
		case 'creating_group':
			return ',,,';
		case 'waiting_to_start':
		case 'in_progress':
			return '...';
		case 'waiting_for_correction':
			return '..?';
		case 'not_started':
		case 'parent':
			return (useNbsp ? ' ' : ''); // &nbsp;
		case 'finished':
			return '///'; // can happen at the end of a piscine when a group is automatically closed
		default:
			return projectUser.status;
	}
};

export const checkDirectAuthSecret = function(req: Request): boolean {
	// Parse parameters from Authorization header
	const authHeader = req.headers['authorization'];
	if (!authHeader || !authHeader.startsWith('Bearer ')) {
		return false;
	}
	if (!process.env.DIRECT_AUTH_SECRET || process.env.DIRECT_AUTH_SECRET === 'enter_your_direct_auth_secret_here') {
		return false;
	}
	const apiKey = authHeader.substring(7); // Remove 'Bearer ' prefix
	return apiKey === process.env.DIRECT_AUTH_SECRET;
};

export const isSingularReqParam = function(param: string | string[] | undefined): param is string {
	return typeof param === 'string';
};

export const isSingularReqParamInt = function(param: string | string[] | undefined, regex: RegExp = /^\d+$/): param is string {
	return typeof param === 'string' && regex.test(param);
};

/**
 * Fetch the most recent primary location for each of the given users, keyed by user id.
 *
 * This replaces a nested include of the form:
 *
 *   locations: { take: 1, where: { primary: true }, orderBy: [{ begin_at: 'desc' }] }
 *
 * A `take` on a to-many relation is per-parent, which Prisma cannot express as a SQL LIMIT.
 * It therefore fetched every location row belonging to every user in the list -- around
 * 432,000 rows, roughly three quarters of the table, on each call -- and then discarded all
 * but one per user in memory.
 *
 * The lateral join below applies the LIMIT 1 per user inside Postgres, so only one row per
 * user is read and returned. Passing the ids as a single array parameter rather than an
 * expanded IN list also keeps this as one entry in pg_stat_statements instead of a separate
 * one per distinct list length.
 *
 * @param prisma The Prisma client to query with
 * @param userIds The ids of the users to look up the latest primary location for
 * @returns A map from user id to that user's most recent primary location
 */
export const getLatestPrimaryLocations = async function(prisma: PrismaClient, userIds: number[]): Promise<Map<number, Location>> {
	if (userIds.length === 0) {
		return new Map();
	}
	const latestLocations = await prisma.$queryRaw<Location[]>`
		SELECT l.id, l."primary", l.host, l.user_id, l.begin_at, l.end_at
		FROM unnest(${userIds}::int[]) AS u(user_id)
		CROSS JOIN LATERAL (
			SELECT id, "primary", host, user_id, begin_at, end_at
			FROM intra_v2.locations
			WHERE user_id = u.user_id AND "primary" = true
			ORDER BY begin_at DESC
			LIMIT 1
		) l
	`;
	return new Map(latestLocations.map((location) => [location.user_id, location]));
};

export interface UserLocationWindow {
	user_id: number;
	from: Date;
	to: Date;
};

/**
 * Fetch the locations of many users at once, each within their own time window.
 *
 * The user overviews used to run one findMany per user inside a loop, which added up to
 * millions of round trips against the locations table. This does the same work in a single
 * query by unnesting the windows into a relation and joining against it, which the
 * (user_id, begin_at) index on locations serves directly.
 *
 * The bounds are passed as epoch milliseconds and converted with `AT TIME ZONE 'UTC'`
 * rather than bound as timestamps, because locations.begin_at is a timestamp without time
 * zone holding UTC and a raw Date bind would be reinterpreted in the session's time zone.
 *
 * @param prisma The Prisma client to query with
 * @param windows One entry per user, giving the window to fetch that user's locations for
 * @returns A map from user id to that user's locations, ordered by begin_at ascending
 */
export const getLocationsInWindowsPerUser = async function(prisma: PrismaClient, windows: UserLocationWindow[]): Promise<Map<number, Location[]>> {
	if (windows.length === 0) {
		return new Map();
	}
	const locations = await prisma.$queryRaw<Location[]>`
		SELECT l.id, l."primary", l.host, l.user_id, l.begin_at, l.end_at
		FROM unnest(
			${windows.map((window) => window.user_id)}::int[],
			${windows.map((window) => window.from.getTime())}::bigint[],
			${windows.map((window) => window.to.getTime())}::bigint[]
		) AS u(user_id, from_ms, to_ms)
		JOIN intra_v2.locations l ON l.user_id = u.user_id
			AND l.begin_at >= to_timestamp(u.from_ms / 1000.0) AT TIME ZONE 'UTC'
			AND l.begin_at <= to_timestamp(u.to_ms / 1000.0) AT TIME ZONE 'UTC'
		ORDER BY l.user_id, l.begin_at ASC
	`;
	const locationsByUserId = new Map<number, Location[]>();
	for (const location of locations) {
		const existing = locationsByUserId.get(location.user_id);
		if (existing) {
			existing.push(location);
		}
		else {
			locationsByUserId.set(location.user_id, [location]);
		}
	}
	return locationsByUserId;
};

/**
 * Look up which of the given users are currently enrolled in a regular cursus, in one query
 * rather than one per user.
 *
 * @param prisma The Prisma client to query with
 * @param userIds The ids of the users to check
 * @returns The subset of those ids that has an ongoing regular cursus
 */
export const getActiveRegularCursusUserIds = async function(prisma: PrismaClient, userIds: number[]): Promise<Set<number>> {
	if (userIds.length === 0) {
		return new Set();
	}
	const now = new Date();
	const cursusUsers = await prisma.cursusUser.findMany({
		where: {
			user_id: {
				in: userIds,
			},
			cursus_id: {
				in: REGULAR_CURSUS_IDS,
			},
			begin_at: {
				lte: now,
			},
			OR: [
				{ end_at: null }, // Currently enrolled
				{ end_at: { gt: now } }, // Future end date
			],
		},
		select: {
			user_id: true,
		},
	});
	return new Set(cursusUsers.map((cursusUser) => cursusUser.user_id));
};
