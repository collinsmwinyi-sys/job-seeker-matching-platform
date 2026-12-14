'use strict';
/**
 * Sample world for the server edition — the same sample dataset the demo
 * ships (6 sample seekers, the 18 Kenya sample jobs + 5 staff/admin sample
 * jobs, 2 employer invites with Amina released to the Nairobi retail chain,
 * a sample staff account and 6 sample payments), expressed in server record
 * shapes. Every record is tagged `sample: true`; unseed removes exactly
 * those records and nothing else.
 *
 * All sample accounts use the password "demo1234" (the same demo logins the
 * standalone shows). Sample employer links use the demo's tokens
 * ("sample-invite-one" / "sample-invite-two") so the links are predictable
 * for testing; only their hashes are stored, like real invites.
 */
const { hashPassword, hashToken } = require('./security');
const { scoreJob } = require('./matching');

const DEMO_PASSWORD = 'demo1234';
const MODES = ['remote', 'hybrid', 'onsite'];
const IMPACT_FIELD = 'Community Impact & Care — Social Work, Volunteering & Internships';
const PATHWAY_TO_API = { social: 'social-work', volunteer: 'volunteering', intern: 'internships' };

function daysAgoISO(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); }
function daysAgoDate(n) { return daysAgoISO(n).slice(0, 10); }

/* Demo job shape -> server job shape. */
function jobFromDemo(j, enteredBy) {
  const impact = String(j.field || '').indexOf('Community Impact & Care') === 0;
  return {
    id: j.id, title: j.title, employer: j.company, location: j.location,
    field: j.field, category: impact ? 'Community Impact & Care' : '',
    pathway: j.pathway ? (PATHWAY_TO_API[j.pathway] || null) : null,
    skills: j.skills || [], roles: j.roles || [], keywords: j.keywords || [],
    workMode: j.work_mode || 'onsite', pay: j.pay || null,
    requiredDocs: Array.isArray(j.required_docs) ? j.required_docs : [],
    requiredDocsNote: j.required_docs_note || '', interviewRequired: j.interview_required !== false,
    status: j.status || 'open', source: 'sample', sample: true,
    enteredBy: enteredBy || 'Overall Admin', createdAt: daysAgoISO(14)
  };
}

const BACKEND_JOBS = [
  { id: 'j1', title: 'Retail Store Manager', company: 'Riverside Retail Group', location: 'Nairobi, Kenya', work_mode: 'onsite', field: 'Retail & Sales', skills: ['sales', 'team leadership', 'customer service', 'inventory', 'p&l', 'merchandising'], roles: ['store manager', 'retail manager', 'general manager'], keywords: ['retail', 'store', 'sales', 'customers', 'team'] },
  { id: 'j2', title: 'Software Engineer (Frontend)', company: 'Kenyan fintech startup', location: 'Remote (Kenya)', work_mode: 'remote', field: 'Technology', skills: ['javascript', 'react', 'html', 'css', 'typescript', 'git'], roles: ['software engineer', 'frontend developer', 'web developer'], keywords: ['software', 'code', 'javascript', 'web', 'developer'] },
  { id: 'j3', title: 'Registered Nurse — Medical Ward', company: 'Nairobi private hospital', location: 'Nairobi, Kenya', work_mode: 'onsite', field: 'Healthcare', skills: ['patient care', 'nursing', 'clinical', 'medication', 'empathy', 'triage'], roles: ['nurse', 'registered nurse', 'healthcare assistant'], keywords: ['nurse', 'patient', 'hospital', 'care', 'clinical'], required_docs: ['education', 'licence'], required_docs_note: 'Degree or diploma in nursing and a valid Nursing Council of Kenya licence' },
  { id: 'j4', title: 'Hotel Front Office Supervisor', company: 'Mombasa beach hotel', location: 'Mombasa, Kenya', work_mode: 'onsite', field: 'Hospitality', skills: ['guest relations', 'front desk', 'hospitality', 'communication', 'bookings', 'customer service'], roles: ['front office supervisor', 'receptionist', 'hotel manager'], keywords: ['hotel', 'guest', 'hospitality', 'front desk'] },
  { id: 'j5', title: 'Digital Marketing Specialist', company: 'Nairobi digital marketing agency', location: 'Nairobi, Kenya', work_mode: 'hybrid', field: 'Marketing', skills: ['seo', 'social media', 'content', 'analytics', 'advertising', 'copywriting'], roles: ['marketing specialist', 'digital marketer', 'content marketer'], keywords: ['marketing', 'social media', 'seo', 'content', 'campaign'] },
  { id: 'j6', title: 'Warehouse Operations Lead', company: 'Thika logistics company', location: 'Thika, Kenya', work_mode: 'onsite', field: 'Operations & Logistics', skills: ['logistics', 'warehouse', 'inventory', 'forklift', 'team leadership', 'safety'], roles: ['operations lead', 'warehouse supervisor', 'logistics coordinator'], keywords: ['warehouse', 'logistics', 'operations', 'inventory'] },
  { id: 'j7', title: 'Financial Analyst', company: 'Nairobi microfinance bank', location: 'Nairobi, Kenya', work_mode: 'hybrid', field: 'Finance', skills: ['excel', 'financial modelling', 'accounting', 'analysis', 'budgeting', 'reporting'], roles: ['financial analyst', 'accountant', 'finance officer'], keywords: ['finance', 'analysis', 'excel', 'budget', 'accounting'] },
  { id: 'j8', title: 'Customer Support Specialist', company: 'Kenyan customer support centre', location: 'Remote (Kenya)', work_mode: 'remote', field: 'Customer Service', skills: ['customer service', 'communication', 'problem solving', 'crm', 'patience', 'support'], roles: ['customer support', 'support specialist', 'customer service representative'], keywords: ['support', 'customer', 'help', 'service'] },
  { id: 'j9', title: 'Primary School Teacher', company: 'Eldoret primary school', location: 'Eldoret, Kenya', work_mode: 'onsite', field: 'Education', skills: ['teaching', 'lesson planning', 'classroom management', 'communication', 'patience', 'curriculum'], roles: ['teacher', 'primary teacher', 'tutor'], keywords: ['teach', 'school', 'students', 'classroom', 'education'] },
  { id: 'j10', title: 'Sous Chef', company: 'Diani beach restaurant', location: 'Diani, Kenya', work_mode: 'onsite', field: 'Hospitality', skills: ['cooking', 'kitchen management', 'food safety', 'menu planning', 'team leadership', 'hygiene'], roles: ['chef', 'sous chef', 'cook'], keywords: ['chef', 'kitchen', 'cooking', 'food', 'restaurant'] },
  { id: 'j11', title: 'Community Social Work Assistant', company: 'Kisumu community services organisation', location: 'Kisumu, Kenya', work_mode: 'onsite', field: IMPACT_FIELD, pathway: 'social', skills: ['social work', 'community support', 'case support', 'communication', 'empathy', 'safeguarding'], roles: ['social worker', 'social work assistant', 'community support worker', 'support worker'], keywords: ['social work', 'community', 'support', 'families', 'case'] },
  { id: 'j12', title: 'Community Outreach Volunteer', company: 'Nairobi youth foundation', location: 'Nairobi, Kenya', work_mode: 'onsite', field: IMPACT_FIELD, pathway: 'volunteer', skills: ['volunteering', 'community outreach', 'communication', 'event support', 'teamwork', 'empathy'], roles: ['volunteer', 'community outreach volunteer', 'community volunteer'], keywords: ['volunteer', 'volunteering', 'community', 'outreach', 'helping'] },
  { id: 'j13', title: 'Youth Mentoring Volunteer', company: 'Nakuru youth mentoring charity', location: 'Nakuru, Kenya', work_mode: 'hybrid', field: IMPACT_FIELD, pathway: 'volunteer', skills: ['mentoring', 'youth work', 'communication', 'patience', 'coaching', 'community support'], roles: ['volunteer', 'youth mentor', 'mentor', 'mentoring volunteer'], keywords: ['mentor', 'mentoring', 'youth', 'volunteer', 'young people'] },
  { id: 'j14', title: 'Social Services Intern — NGO Programme', company: 'Nairobi NGO', location: 'Nairobi, Kenya', work_mode: 'onsite', field: IMPACT_FIELD, pathway: 'intern', pay: { kind: 'unpaid', label: 'Unpaid internship', detail: 'Training, mentoring & certificate — no salary' }, skills: ['case support', 'community support', 'report writing', 'data entry', 'social work', 'programme support'], roles: ['intern', 'internship', 'social services intern', 'ngo programme intern', 'trainee'], keywords: ['intern', 'internship', 'ngo', 'programme', 'social services', 'trainee'] },
  { id: 'j15', title: 'Software Development Intern', company: 'Kenyan software company', location: 'Remote (Kenya)', work_mode: 'remote', field: 'Technology', pay: { kind: 'paid', label: 'Paid internship', detail: 'KES 30,000/month stipend' }, skills: ['javascript', 'html', 'css', 'git', 'react', 'problem solving'], roles: ['intern', 'internship', 'software development intern', 'software intern', 'developer intern', 'trainee'], keywords: ['intern', 'internship', 'software', 'code', 'javascript', 'developer', 'trainee'] },
  { id: 'j16', title: 'Marketing Intern', company: 'Nairobi marketing agency', location: 'Nairobi, Kenya', work_mode: 'hybrid', field: 'Marketing', pay: { kind: 'paid', label: 'Paid internship', detail: 'KES 25,000/month stipend' }, skills: ['social media', 'content', 'analytics', 'copywriting', 'seo', 'advertising'], roles: ['intern', 'internship', 'marketing intern', 'digital marketing intern', 'trainee'], keywords: ['intern', 'internship', 'marketing', 'social media', 'content', 'campaign', 'trainee'] },
  { id: 'j17', title: 'Community Programmes Intern', company: 'Mombasa community foundation', location: 'Mombasa, Kenya', work_mode: 'onsite', field: IMPACT_FIELD, pathway: 'intern', pay: { kind: 'paid', label: 'Paid internship', detail: 'KES 20,000/month stipend' }, skills: ['community support', 'programme support', 'communication', 'event support', 'report writing', 'empathy'], roles: ['intern', 'internship', 'community programmes intern', 'programme intern', 'community intern', 'trainee'], keywords: ['intern', 'internship', 'community', 'programme', 'outreach', 'trainee'] },
  { id: 'j18', title: 'Design Intern', company: 'Nairobi design studio', location: 'Nairobi, Kenya', work_mode: 'hybrid', field: 'Design', pay: { kind: 'unpaid', label: 'Unpaid internship', detail: 'Training, mentoring & portfolio reviews — no salary' }, skills: ['graphic design', 'figma', 'creativity', 'branding', 'social media', 'content'], roles: ['intern', 'internship', 'design intern', 'graphic design intern', 'trainee'], keywords: ['intern', 'internship', 'design', 'figma', 'creative', 'portfolio'] }
];

const SAMPLE_JOBS = [
  { id: 'sj1', title: 'Community Health Worker', company: 'Kisumu community health NGO', location: 'Kisumu, Kenya', work_mode: 'onsite', field: IMPACT_FIELD, pathway: 'social', skills: ['community support', 'health education', 'communication', 'empathy', 'record keeping'], roles: ['community health worker', 'community support worker'], keywords: ['community', 'health', 'support', 'outreach'], enteredBy: 'Kevin Maina' },
  { id: 'sj2', title: 'Marketing Intern', company: 'Nakuru digital agency', location: 'Nakuru, Kenya', work_mode: 'hybrid', field: 'Marketing', pay: { kind: 'paid', label: 'Paid internship', detail: 'KES 15,000/month stipend' }, skills: ['social media', 'content', 'copywriting', 'analytics'], roles: ['intern', 'marketing intern', 'trainee'], keywords: ['intern', 'internship', 'marketing', 'social media', 'trainee'], enteredBy: 'Kevin Maina' },
  { id: 'sj3', title: 'Programme Support Intern — NGO', company: 'Nairobi relief NGO', location: 'Nairobi, Kenya', work_mode: 'onsite', field: IMPACT_FIELD, pathway: 'intern', pay: { kind: 'unpaid', label: 'Unpaid internship', detail: 'Training, mentoring & certificate — no salary' }, skills: ['programme support', 'data entry', 'report writing', 'community support'], roles: ['intern', 'programme intern', 'trainee'], keywords: ['intern', 'internship', 'ngo', 'programme', 'trainee'], enteredBy: 'Overall Admin' },
  { id: 'sj4', title: 'Customer Support Specialist (Remote)', company: 'Kenyan support centre', location: 'Remote (Kenya)', work_mode: 'remote', field: 'Customer Service', skills: ['customer service', 'communication', 'problem solving', 'crm', 'patience'], roles: ['customer support', 'support specialist'], keywords: ['support', 'customer', 'help', 'service'], enteredBy: 'Overall Admin' },
  { id: 'sj5', title: 'Events Volunteer', company: 'Eldoret community festival trust', location: 'Eldoret, Kenya', work_mode: 'hybrid', field: IMPACT_FIELD, pathway: 'volunteer', skills: ['event support', 'teamwork', 'communication', 'community outreach'], roles: ['volunteer', 'events volunteer'], keywords: ['volunteer', 'events', 'community', 'helping'], enteredBy: 'Kevin Maina' }
];

const VIDEO_QS = [
  'Tell us about yourself and the work you\'re looking for.',
  'What is your strongest skill, and how have you used it?',
  'Tell us about a challenge you handled well.',
  'Why should an employer choose you?'
];
function sampleVideoAnswers(mode) {
  const durs = [62, 48, 55, 41];
  return VIDEO_QS.map((q, i) => ({
    question: q, mode, durationSec: mode === 'typed' ? 0 : durs[i],
    text: mode === 'typed' ? 'Sample typed answer (fallback).' : '', transcript: '', mediaRef: null
  }));
}
const INTRO_QS = [
  'Let\'s start with an introduction: who are you, and what kind of work are you looking for?',
  'What is your strongest experience so far? Tell us about a role or project you\'re proud of.',
  'Which of your skills do you use best at work, and how have you used them?',
  'What kind of team, manager, and working environment do you do your best work in?',
  'Finally, what are your goals for your next job, and what should a matching employer know about you?'
];
function sampleIntro(answers, score, summary, keywords, mode) {
  const thread = [];
  answers.forEach((a, i) => {
    thread.push({ from: 'interviewer', text: INTRO_QS[i] || 'Tell me more.' });
    thread.push({ from: 'seeker', text: a });
  });
  return {
    keywords,
    part1: { done: true, thread, score, summary, completedAt: daysAgoISO(6) },
    part2: { done: true, answers: sampleVideoAnswers(mode || 'video'), completedAt: daysAgoISO(6) }
  };
}
function emptyInterview() {
  return { keywords: [], part1: { done: false, thread: [], score: null, summary: '', completedAt: null }, part2: { done: false, answers: [], completedAt: null } };
}
function verifiedRecord(docType) {
  return { status: 'verified', docType, selfieRef: 'sample:selfie', idFrontRef: 'sample:id-front', idBackRef: docType === 'passport' ? null : 'sample:id-back', submittedAt: daysAgoISO(6) };
}
function baseProfile(o) {
  return Object.assign({
    location: '', field: '', category: '', pathways: ['social', 'volunteer', 'intern'], skills: [],
    experience: '', desiredRoles: [], workModes: MODES.slice(), internPayPref: 'any', cvFileName: '', cvText: ''
  }, o);
}

function buildSeekers() {
  const pw = () => hashPassword(DEMO_PASSWORD);
  const aminaAnswers = [
    'I am Amina Njoroge, and I am looking for Store Manager, Retail Manager roles.',
    'I have solid experience behind me, and I am proud of the results I delivered for my team and my customers.',
    'My strongest skills are sales, team leadership, customer service, inventory, merchandising, and I use them every day at work.',
    'I do my best work in a supportive team with a clear and fair manager.',
    'My goal for my next job is to grow and take on more responsibility, and employers should know I am reliable and ready to start.'
  ];
  const seekers = [
    {
      id: 'seeker_sample_amina', name: 'Amina Njoroge', email: 'amina.demo@example.com', phone: '+2540700000001', passwordHash: pw(), createdAt: '2026-07-12T09:00:00.000Z', sample: true,
      verification: verifiedRecord('national-id'),
      profile: baseProfile({
        location: 'Nairobi, Kenya', field: 'Retail & Sales',
        skills: ['sales', 'team leadership', 'customer service', 'inventory', 'merchandising', 'cash handling'],
        experience: '8 years in retail, most recently a store manager leading a team of 12 in a busy Nairobi store.',
        desiredRoles: ['Store Manager', 'Retail Manager'], cvFileName: 'Amina_Njoroge_CV.txt',
        cvText: 'Amina Njoroge — Retail Store Manager\n8 years of retail experience: sales, team leadership, customer service, inventory and merchandising. Most recently Store Manager leading a team of 12.'
      }),
      interview: sampleIntro(aminaAnswers, 88,
        'Introduction summary: Amina Njoroge is looking for Store Manager, Retail Manager. Key skills mentioned: sales, team leadership, customer service, inventory, merchandising. Their answers were detailed and specific, showing clear experience and goals.',
        ['retail', 'store', 'sales'])
    },
    {
      id: 'seeker_sample_brian', name: 'Brian Otieno', email: 'brian.demo@example.com', phone: '+2540700000002', passwordHash: pw(), createdAt: '2026-09-03T09:00:00.000Z', sample: true,
      verification: verifiedRecord('passport'),
      profile: baseProfile({
        location: 'Kisumu, Kenya', field: 'Other',
        skills: ['astrophotography', 'beekeeping', 'telescope repair'],
        experience: 'Hobbyist beekeeper and amateur astronomer looking for a first formal role.',
        desiredRoles: ['Beekeeper', 'Astronomy Assistant'], cvFileName: 'Brian_Otieno_CV.txt',
        cvText: 'Brian Otieno — beekeeping and astrophotography hobbyist.'
      }),
      interview: sampleIntro(
        ['I keep bees and photograph the night sky.', 'I have kept bees for three years.', 'Beekeeping, astrophotography, telescope repair.', 'A quiet team outdoors.', 'I want a first formal job.'],
        41, 'Introduction summary: Brian Otieno is looking for Beekeeper, Astronomy Assistant roles. Their answers were brief.',
        ['beekeeping'], 'typed')
    },
    {
      id: 'seeker_sample_catherine', name: 'Catherine Wanjiku', email: 'catherine.demo@example.com', phone: '+2540700000003', passwordHash: pw(), createdAt: '2026-11-18T09:00:00.000Z', sample: true,
      verification: verifiedRecord('national-id'),
      profile: baseProfile({}),
      interview: emptyInterview()
    },
    {
      id: 'seeker_sample_david', name: 'David Kiprop', email: 'david.demo@example.com', phone: '+2540700000004', passwordHash: pw(), createdAt: '2026-11-25T09:00:00.000Z', sample: true,
      verification: { status: 'unverified', docType: null, selfieRef: null, idFrontRef: null, idBackRef: null, submittedAt: null },
      profile: baseProfile({}),
      interview: emptyInterview()
    },
    {
      id: 'seeker_sample_esther', name: 'Esther Muthoni', email: 'esther.demo@example.com', phone: '+2540700000005', passwordHash: pw(), createdAt: '2026-06-20T09:00:00.000Z', sample: true,
      verification: verifiedRecord('national-id'),
      profile: baseProfile({
        location: 'Nairobi, Kenya', field: 'Healthcare',
        skills: ['patient care', 'nursing', 'clinical', 'medication', 'empathy', 'triage'],
        experience: '6 years as a registered nurse in medical wards.',
        desiredRoles: ['Nurse', 'Registered Nurse'], cvFileName: 'Esther_Muthoni_CV.txt',
        cvText: 'Esther Muthoni — Registered Nurse, 6 years of ward experience.'
      }),
      interview: sampleIntro(
        ['I am Esther Muthoni, and I am looking for Nurse, Registered Nurse roles.', 'I have solid experience behind me, and I am proud of the results I delivered for my team and my customers.', 'My strongest skills are patient care, nursing, empathy, triage, and I use them every day at work.', 'I do my best work in a supportive team with a clear and fair manager.', 'My goal for my next job is to grow and take on more responsibility, and employers should know I am reliable and ready to start.'],
        82, 'Introduction summary: Esther Muthoni is looking for Nurse, Registered Nurse. Key skills mentioned: patient care, nursing, empathy, triage. Their answers were detailed and specific, showing clear experience and goals.',
        ['nurse', 'patient', 'care'])
    },
    {
      id: 'seeker_sample_faith', name: 'Faith Achieng', email: 'faith.demo@example.com', phone: '+2540700000006', passwordHash: pw(), createdAt: '2026-10-08T09:00:00.000Z', sample: true,
      verification: verifiedRecord('national-id'),
      profile: baseProfile({
        location: 'Nairobi, Kenya', field: 'Marketing',
        skills: ['social media', 'content', 'analytics', 'copywriting', 'seo', 'advertising'],
        experience: '2 years running social media accounts for small businesses.',
        desiredRoles: ['Marketing Intern', 'Digital Marketer'], cvFileName: 'Faith_Achieng_CV.txt',
        cvText: 'Faith Achieng — social media and content marketer.'
      }),
      interview: sampleIntro(
        ['I am Faith Achieng, and I am looking for Marketing Intern, Digital Marketer roles.', 'I have solid experience behind me, and I am proud of the results I delivered for my team and my customers.', 'My strongest skills are social media, content, analytics, copywriting, and I use them every day at work.', 'I do my best work in a supportive team with a clear and fair manager.', 'My goal for my next job is to grow and take on more responsibility, and employers should know I am reliable and ready to start.'],
        76, 'Introduction summary: Faith Achieng is looking for Marketing Intern, Digital Marketer. Key skills mentioned: social media, content, analytics, copywriting. Their answers were detailed and specific, showing clear experience and goals.',
        ['marketing', 'social media', 'content'])
    }
  ];
  return seekers;
}

function samplePresent(db) {
  return db.seekers.some(s => s.sample) || db.jobs.some(j => j.sample) ||
    db.invites.some(i => i.sample) || db.payments.some(p => p.sample) || db.staff.some(s => s.sample);
}

/** Builds the whole sample world into `db` (in memory). Returns false when
 *  sample data is already present (idempotent). Caller saves. */
function buildSampleWorld(db) {
  if (samplePresent(db)) return false;

  db.staff.push({
    id: 'staff_sample_kevin', name: 'Kevin Maina', email: 'kevin.staff@matchwork.demo',
    passwordHash: hashPassword(DEMO_PASSWORD), role: 'staff', active: true, jobsEntered: 3,
    createdAt: daysAgoISO(20), sample: true
  });

  BACKEND_JOBS.forEach(j => db.jobs.push(jobFromDemo(j, 'Overall Admin')));
  SAMPLE_JOBS.forEach(j => db.jobs.push(jobFromDemo(j, j.enteredBy)));

  const inviteJobs = [
    { id: 'esample1', title: 'Hotel Front Office Supervisor', company: 'Mombasa beach hotel group', location: 'Mombasa, Kenya', work_mode: 'onsite', field: 'Hospitality', skills: ['guest relations', 'front desk', 'hospitality', 'communication', 'bookings'], roles: ['front office supervisor', 'receptionist'], keywords: ['hotel', 'guest', 'hospitality'] },
    { id: 'esample2', title: 'Retail Store Manager', company: 'Nairobi retail chain', location: 'Nairobi, Kenya', work_mode: 'onsite', field: 'Retail & Sales', skills: ['sales', 'team leadership', 'customer service', 'inventory', 'merchandising'], roles: ['store manager', 'retail manager'], keywords: ['retail', 'store', 'sales', 'customers'] }
  ];
  inviteJobs.forEach(j => {
    const job = jobFromDemo(j, 'Employer invite (' + j.company + ')');
    job.source = 'invite';
    db.jobs.push(job);
  });

  const seekers = buildSeekers();
  seekers.forEach(s => db.seekers.push(s));
  const byId = id => db.seekers.find(s => s.id === id);
  const jobById = id => db.jobs.find(j => j.id === id);

  function application(id, seekerId, jobId, outcome, daysAgo) {
    const seeker = byId(seekerId); const job = jobById(jobId);
    return {
      id, seekerId, jobId, appliedAt: daysAgoISO(daysAgo),
      matchScore: seeker && job ? (scoreJob(seeker, job).score || null) : null,
      jobInterview: { done: true, thread: [{ from: 'seeker', text: 'Sample application' }], completedAt: daysAgoISO(daysAgo) },
      outcome, stagedOutcome: null, sample: true
    };
  }
  db.applications.push(application('app_sample_amina_esample2', 'seeker_sample_amina', 'esample2', 'AI Interview Completed / In Review', 2));
  db.applications.push(application('app_sample_amina_j5', 'seeker_sample_amina', 'j5', 'Shortlisted', 4));
  db.applications.push(application('app_sample_esther_j3', 'seeker_sample_esther', 'j3', 'Selected / Passed', 6));
  db.applications.push(application('app_sample_faith_j16', 'seeker_sample_faith', 'j16', 'Waitlisted', 3));
  db.applications.push(application('app_sample_faith_j5', 'seeker_sample_faith', 'j5', 'Not Selected', 5));

  const amina = 'seeker_sample_amina';
  db.invites.push({
    id: 'inv_sample_one', tokenHash: hashToken('sample-invite-one'), employerName: 'Mombasa beach hotel group',
    contactEmail: 'hr@mombasa-hotel.example', contactPerson: 'Sample HR Manager',
    status: 'submitted', createdAt: daysAgoISO(2), jobId: 'esample1', pendingRevision: null,
    releases: [], decision: {}, handover: {}, sample: true,
    chat: { messages: [], strikesEmployer: 0, strikesSeeker: 0, paused: false }
  });
  db.invites.push({
    id: 'inv_sample_two', tokenHash: hashToken('sample-invite-two'), employerName: 'Nairobi retail chain',
    contactEmail: 'hr@nairobi-retail.example', contactPerson: 'Sample Store Director',
    status: 'approved', createdAt: daysAgoISO(5), jobId: 'esample2', pendingRevision: null,
    releases: [{
      seekerId: amina, feeStatus: 'paid', feeAmount: 2500, feeConfirmedAt: daysAgoISO(1),
      paymentId: 'pay_sample_fee_amina', released: true, releasedAt: daysAgoISO(1)
    }],
    decision: {}, handover: {}, sample: true,
    chat: {
      messages: [
        { id: 'msg_sample_1', seekerId: amina, side: 'employer', text: 'Hello Amina, thank you for your application. Can you tell us about your experience leading a retail team?', at: daysAgoISO(1) },
        { id: 'msg_sample_2', seekerId: amina, side: 'seeker', text: 'Hello, and thank you. I led a team of 12 as a store manager for three years, and I handled sales targets, stock and customer service.', at: daysAgoISO(1) },
        { id: 'msg_sample_3', seekerId: amina, side: 'employer', text: 'That sounds great. What is your notice period, and are you able to start this month?', at: daysAgoISO(0) }
      ],
      strikesEmployer: 1, strikesSeeker: 0, paused: false
    }
  });
  db.blockedLog.push({
    id: 'blk_sample_1', inviteId: 'inv_sample_two', seekerId: amina, side: 'employer',
    redacted: '••••••••••••••••••••', at: daysAgoISO(1), sample: true
  });

  const jobLabel = id => { const j = jobById(id); return j ? j.title : ''; };
  const seekerLabel = id => { const s = byId(id); return s ? s.name : ''; };
  const pay = (id, daysAgo, employer, type, jobId, seekerId, amountKes, method, status, reference, notes) => ({
    id, date: daysAgoISO(daysAgo), employer, type, jobId, seekerId,
    jobLabel: jobId ? jobLabel(jobId) : '', candidateLabel: seekerId ? seekerLabel(seekerId) : '',
    amountKes, method, status, reference, notes, releaseId: null, sample: true
  });
  const fee = pay('pay_sample_fee_amina', 1, 'Nairobi retail chain', 'Interview fee', 'esample2', amina, 2500, 'M-Pesa', 'Confirmed', 'QK7X2P9LMN', 'Sample record — interview fee for a released candidate.');
  fee.releaseId = 'inv_sample_two:' + amina;
  db.payments.push(fee);
  db.payments.push(pay('pay_sample_hire_esther', 4, 'Nairobi private hospital', 'Pay per hire — Professional', 'j3', 'seeker_sample_esther', 30000, 'Bank transfer', 'Confirmed', 'BNK-2026-118', 'Sample record — hire confirmed.'));
  db.payments.push(pay('pay_sample_fee_ci', 2, 'Kisumu community services organisation', 'Interview fee — Community Impact', 'j11', null, 1300, 'M-Pesa', 'Pending', '', 'Sample record — awaiting confirmation.'));
  db.payments.push(pay('pay_sample_intern_faith', 3, 'Nairobi marketing agency', 'Internship placement — Paid', 'j16', 'seeker_sample_faith', 5000, 'M-Pesa', 'Confirmed', 'QH3M8ZK2RT', 'Sample record.'));
  db.payments.push(pay('pay_sample_sub_hotel', 0, 'Mombasa beach hotel group', 'Subscription — Growth', null, null, 19500, 'Bank transfer', 'Pending', '', 'Sample record — monthly subscription, awaiting payment.'));
  db.payments.push(pay('pay_sample_report_faith', 5, 'Nairobi digital marketing agency', 'Verified candidate report', 'j5', 'seeker_sample_faith', 2000, 'Cash', 'Confirmed', '', 'Sample record.'));

  return true;
}

/** Removes exactly the sample records (and anything that hangs off them:
 *  their sessions, applications, verification links and blocked-log rows). */
function removeSampleWorld(db) {
  const seekerIds = new Set(db.seekers.filter(s => s.sample).map(s => s.id));
  const inviteIds = new Set(db.invites.filter(i => i.sample).map(i => i.id));
  db.seekers = db.seekers.filter(s => !s.sample);
  db.jobs = db.jobs.filter(j => !j.sample);
  db.invites = db.invites.filter(i => !i.sample);
  db.payments = db.payments.filter(p => !p.sample);
  db.staff = db.staff.filter(s => !s.sample);
  db.applications = db.applications.filter(a => !a.sample && !seekerIds.has(a.seekerId));
  db.sessions = db.sessions.filter(s => !seekerIds.has(s.userId));
  db.blockedLog = db.blockedLog.filter(b => !b.sample && !inviteIds.has(b.inviteId));
  db.verifyLinks = (db.verifyLinks || []).filter(l => !seekerIds.has(l.seekerId));
}

module.exports = { buildSampleWorld, removeSampleWorld, samplePresent, DEMO_PASSWORD };
