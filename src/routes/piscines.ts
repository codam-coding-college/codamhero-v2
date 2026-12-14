import { Express, Response } from 'express';
import passport from 'passport';
import { PrismaClient } from '@prisma/client';
import { checkDirectAuthSecret, formatDate, getAllSelectionPiscines, getLatestSelectionPiscine, hasLimitedPiscineHistoryAccess, numberToMonth, projectStatusToString, isSingularReqParamInt, isSingularReqParam } from '../utils';
import { checkIfStudentOrStaff, checkIfCatOrStaff, checkIfPiscineHistoryAccess } from '../handlers/middleware';
import { getSelectionPiscineData } from '../handlers/piscine';
import { IntraUser } from '../intra/oauth';

export const parsePiscineParams = function(req: any): { year: number, month: string } | null {
	if (!isSingularReqParamInt(req.params.year, /^\d{4}$/) || !isSingularReqParam(req.params.month)) {
		return null;
	}
	const year = parseInt(req.params.year);
	const month = req.params.month;
	return { year, month };
};

const respondPiscineCSV = async function(prisma: PrismaClient, res: Response, year: number, month: string) {
	const { data: { users, logtimes, dropouts, potentialDropouts, activeStudents, projects }, isCached } = await getSelectionPiscineData(prisma, year, month, true);

	const now = new Date();
	res.setHeader('Content-Type', 'text/csv');
	res.setHeader('Content-Disposition', `attachment; filename="piscine-${year}-${month}-export-${formatDate(now).replace(' ', '-')}.csv"`);

	const headers = [
		'login',
		'active_student',
		'dropout',
		'potential_dropout',
		'last_login_at',
		'logtime_week_one',
		'logtime_week_two',
		'logtime_week_three',
		'logtime_week_four',
		'logtime_total',
		'level',
	];

	// Loop over all projects and add their slugs to the headers
	for (const project of projects) {
		headers.push(project.slug.replace(/\,\-_\s/g, ''));
	}

	res.write(headers.join(',') + '\n');

	for (const user of users) {
		const logtime = logtimes[user.login];
		const dropout = dropouts[user.login] ? 'yes' : 'no';
		const potentialDropout = potentialDropouts[user.login] ? 'yes' : 'no';
		const activeStudent = activeStudents[user.login] ? 'yes' : 'no';

		const row = [
			user.login,
			activeStudent,
			dropout,
			potentialDropout,
			formatDate(user.locations[0]?.begin_at),
			logtime.weekOne / 60 / 60, // Convert seconds to hours
			logtime.weekTwo / 60 / 60,
			logtime.weekThree / 60 / 60,
			logtime.weekFour / 60 / 60,
			logtime.total / 60 / 60,
			user.cursus_users[0]?.level || 0,
		];

		// Add every user's project to the row
		for (const project_user of user.project_users) {
			row.push(projectStatusToString(project_user, false));
		}

		res.write(row.join(',') + '\n');
	}
	res.end();
};

export const setupPiscinesRoutes = function(app: Express, prisma: PrismaClient): void {
	app.get('/piscines', passport.authenticate('session'), checkIfStudentOrStaff, async (req, res) => {
		// Redirect to latest year and month defined in the database
		const latest = await getLatestSelectionPiscine(prisma);
		if (latest) {
			return res.redirect(`/piscines/${latest.year}/${latest.month}`);
		}
		else {
			// No pisciners found, return 404
			return res.status(404).send('No pisciners found');
		}
	});

	app.get('/piscines/:year/:month', passport.authenticate('session'), checkIfStudentOrStaff, checkIfCatOrStaff, checkIfPiscineHistoryAccess, async (req, res) => {
		// Parse parameters
		const params = parsePiscineParams(req);
		if (!params) {
			return res.status(400).send('Invalid parameters');
		}

		// Find all possible piscines from the database (if not staff, limit to the current year)
		const piscines = await getAllSelectionPiscines(prisma, hasLimitedPiscineHistoryAccess(req.user as IntraUser));

		const { data: { users, stats, logtimes, dropouts, potentialDropouts, activeStudents, projects }, isCached } = await getSelectionPiscineData(prisma, params.year, params.month, false);

		res.setHeader('X-Cache', (isCached ? 'HIT' : 'MISS'));
		return res.render('piscines.njk', { piscines, projects, users, stats, logtimes, dropouts, potentialDropouts, activeStudents, month: params.month, year: params.year, subtitle: `${params.year} ${params.month}` });
	});

	app.get('/piscines/:year/:month/csv', passport.authenticate('session'), checkIfStudentOrStaff, checkIfCatOrStaff, checkIfPiscineHistoryAccess, async (req, res) => {
		// Parse parameters
		const params = parsePiscineParams(req);
		if (!params) {
			return res.status(400).send('Invalid parameters');
		}

		return await respondPiscineCSV(prisma, res, params.year, params.month);
	});

	app.get('/piscines/:year/:month/csv/keyauth', async (req, res) => {
		// Parse parameters
		const params = parsePiscineParams(req);
		if (!params) {
			return res.status(400).send('Invalid parameters');
		}

		// Check if the key in the Authorization header is valid
		if (!checkDirectAuthSecret(req)) {
			return res.status(401).send('Unauthorized');
		}

		return await respondPiscineCSV(prisma, res, params.year, params.month);
	});
};
