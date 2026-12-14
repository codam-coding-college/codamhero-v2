import { Express } from 'express';
import passport from 'passport';
import { PrismaClient } from '@prisma/client';
import { Cohort, getAllCohorts, getAllDiscoPiscines, getAllSelectionPiscines, getLatestDiscoPiscine, getLatestSelectionPiscine, numberToMonth, shortenDiscoPiscineCursusName } from '../utils';
import { PISCINE_CURSUS_IDS, REGULAR_CURSUS_IDS } from '../intra/cursus';
import { parsePiscineParams } from './piscines';
import { parseDiscoPiscineParams } from './disco';

export const setupUsersRoutes = function(app: Express, prisma: PrismaClient): void {
	app.get('/users', passport.authenticate('session'), (req, res) => {
		return res.redirect('/users/students');
	});

	app.get('/users/students', passport.authenticate('session'), async (req, res) => {
		const cohorts: Cohort[] = await getAllCohorts(prisma);

		const users = await prisma.user.findMany({
			where: {
				login: {
					not: {
						startsWith: '3b3-',
					},
				},
				kind: {
					not: "admin",
				},
				cursus_users: {
					some: {
						cursus_id: 21,
						end_at: null, // Exclude dropouts
					},
				},
				alumnized_at: null, // Exclude alumni
			},
			include: {
				cursus_users: {
					where: {
						cursus_id: 21,
					},
				},
			},
			orderBy: [
				{ usual_full_name: 'asc' }
			],
		});

		return res.render('users.njk', { subtitle: 'Students', cohorts, users });
	});

	app.get('/users/students/:year', passport.authenticate('session'), async (req, res) => {
		const year = parseInt(req.params.year);

		const cohorts: Cohort[] = await getAllCohorts(prisma);

		const users = await prisma.user.findMany({
			where: {
				login: {
					not: {
						startsWith: '3b3-',
					},
				},
				kind: {
					not: "admin",
				},
				cursus_users: {
					some: {
						cursus_id: 21,
						begin_at: {
							gte: new Date(`${year}-01-01`),
							lt: new Date(`${year + 1}-01-01`),
						},
					},
				},
				// Include dropouts and alumni for the year overview
			},
			include: {
				cursus_users: {
					where: {
						cursus_id: 21,
					},
				},
			},
			orderBy: [
				{ usual_full_name: 'asc' }
			],
		});

		return res.render('users.njk', { subtitle: `Students (${year} cohort)`, cohorts, users, year });
	});

	app.get('/users/alumni', passport.authenticate('session'), async (req, res) => {
		const users = await prisma.user.findMany({
			where: {
				login: {
					not: {
						startsWith: '3b3-',
					},
				},
				kind: {
					not: "admin",
				},
				alumnized_at: {
					not: null, // Only include alumni
				},
			},
			include: {
				cursus_users: {
					where: {
						cursus_id: 21,
					},
				},
			},
			orderBy: [
				{ usual_full_name: 'asc' }
			],
		});

		return res.render('users.njk', { subtitle: 'Alumni', users });
	});

	app.get('/users/staff', passport.authenticate('session'), async (req, res) => {
		const users = await prisma.user.findMany({
			where: {
				login: {
					not: {
						startsWith: '3b3-',
					},
				},
				kind: "admin",
				cursus_users: {
					some: {
						cursus_id: {
							in: REGULAR_CURSUS_IDS,
						},
						end_at: null,
					},
				},
			},
			orderBy: [
				{ usual_full_name: 'asc' }
			],
		});

		return res.render('users.njk', { subtitle: 'Staff', users });
	});

	app.get('/users/pisciners', passport.authenticate('session'), async (req, res) => {
		// Redirect to latest year and month defined in the database
		const latest = await getLatestSelectionPiscine(prisma);
		if (latest) {
			return res.redirect(`/users/pisciners/${latest.year}/${latest.month}`);
		}
		else {
			// No pisciners found, return 404
			res.status(404);
			return;
		}
	});

	// TODO: Make sure the year starts with 20 and the month is between 01 and 12
	app.get('/users/pisciners/:year/:month', passport.authenticate('session'), async (req, res) => {
		// Parse parameters
		const params = parsePiscineParams(req);
		if (!params) {
			return res.status(400).send('Invalid parameters');
		}

		// Find all possible piscines from the database
		const piscines = await getAllSelectionPiscines(prisma);

		// Find all users for the given year and month
		const users = await prisma.user.findMany({
			where: {
				pool_year: params.year.toString(),
				pool_month: params.month,
				login: {
					not: {
						startsWith: '3b3-',
					},
				},
				kind: {
					not: "admin",
				},
				cursus_users: {
					some: {
						cursus_id: {
							in: PISCINE_CURSUS_IDS,
						},
					},
				},
			},
			include: {
				cursus_users: {
					where: {
						cursus_id: {
							in: PISCINE_CURSUS_IDS,
						},
					},
				},
			},
			orderBy: [
				{ usual_full_name: 'asc' }
			],
		});

		return res.render('users.njk', { subtitle: `Selection Pisciners (${params.year} ${params.month})`, piscines, users, year: params.year, month: params.month });
	});

	app.get('/users/disco', passport.authenticate('session'), async (req, res) => {
		// Redirect to latest year and week defined in the database
		const latest = await getLatestDiscoPiscine(prisma);
		if (latest) {
			return res.redirect(`/users/disco/${latest.year}/${latest.week}/${latest.cursus.id}`);
		}
		else {
			// No discovery pisciners found, return 404
			res.status(404);
			return;
		}
	});

	app.get('/users/disco/:year/:week', passport.authenticate('session'), async (req, res) => {
		// No cursus_id provided, redirect to the first discovery piscine found in corresponding year and week
		const year = parseInt(req.params.year);
		const week = parseInt(req.params.week);
		const discopiscines = await getAllDiscoPiscines(prisma);
		const discopiscine = discopiscines.find(p => p.year === year && p.week === week);
		if (!discopiscine) {
			console.log(`No discovery piscine found for year ${year} and week ${week}`);
			res.status(404);
			return;
		}
		return res.redirect(`/users/disco/${year}/${week}/${discopiscine.cursus.id}`);
	});

	// TODO: Make sure the year starts with 20 and the week is between 01 and 53
	app.get('/users/disco/:year/:week/:cursus_id', passport.authenticate('session'), async (req, res) => {
		// Parse parameters
		const params = parseDiscoPiscineParams(req);
		if (!params) {
			return res.status(400).send('Invalid parameters');
		}

		// Find all possible piscines from the database
		const discopiscines = await getAllDiscoPiscines(prisma);

		// Get the discovery piscine based on the year and week
		const discopiscine = discopiscines.find(p => p.year === params.year && p.week === params.week);
		if (!discopiscine) {
			console.log(`No discovery piscine found for year ${params.year} and week ${params.week}`);
			res.status(404);
			return;
		}

		// Find all users with a discovery piscine that matches the end_at of the discopiscine in question
		const users = await prisma.user.findMany({
			where: {
				login: {
					not: {
						startsWith: '3b3-',
					},
				},
				kind: {
					not: "admin",
				},
				cursus_users: {
					some: {
						cursus_id: discopiscine.cursus.id,
						end_at: {
							in: discopiscine.end_ats,
						},
					},
				},
			},
			include: {
				cursus_users: {
					where: {
						cursus_id: discopiscine.cursus.id,
						end_at: {
							in: discopiscine.end_ats,
						},
					},
				},
			},
			orderBy: [
				{ usual_full_name: 'asc' }
			],
		});

		return res.render('users.njk', { subtitle: `Discovery Pisciners (${params.year} week ${params.week}: ${shortenDiscoPiscineCursusName(discopiscine.cursus.name)})`, discopiscines, users, year: params.year, week: params.week, cursus_id: params.cursus_id });
	});
};
