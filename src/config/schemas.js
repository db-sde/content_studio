import {
  Info, BarChart3, HelpCircle, GraduationCap, Award, CheckSquare,
  FileText, CreditCard, Landmark, Table, BookOpen, UserCheck,
  Briefcase, Star, MessageSquare
} from 'lucide-react';
import { universityIdOf, isUniversityUnmatched } from './universities.js';
import { repairEntities } from './textEntities.js';

export const PAGE_TYPES = {
  UNIVERSITY: 'university',
  COURSE: 'course',
  SPECIALIZATION: 'specialization',
  BLOG: 'blog',
  CATEGORY: 'category'
};

// Shared repeater sub-field configs (reused across page types where the ACF spec repeats them)
const REVIEWS_SUBFIELDS = [
  { key: 'review_text', label: 'Review Text', type: 'textarea', placeholder: 'e.g. This program helped me transition into...' },
  { key: 'reviewer_name', label: 'Reviewer Name', type: 'text', placeholder: 'e.g. Rohit Sharma' },
  { key: 'reviewer_label', label: 'Reviewer Label', type: 'text', placeholder: 'e.g. Batch of 2024' }
];

const FAQS_SUBFIELDS = [
  { key: 'question', label: 'Question', type: 'text', placeholder: 'e.g. Is this program approved by UGC?' },
  { key: 'answer', label: 'Answer', type: 'textarea', placeholder: 'e.g. Yes, this program is recognized by the UGC-DEB.' }
];

const JOB_PROFILES_SUBFIELDS = [
  { key: 'job_title', label: 'Job Title', type: 'text', placeholder: 'e.g. Product Marketing Manager' },
  { key: 'avg_salary', label: 'Average Salary', type: 'text', placeholder: 'e.g. ₹10 LPA' }
];

const HIGHLIGHTS_SUBFIELDS = [
  { key: 'highlight_title', label: 'Highlight Title', type: 'text', placeholder: 'e.g. Industry-Aligned Curriculum' },
  { key: 'highlight_description', label: 'Highlight Description', type: 'text', placeholder: 'e.g. Designed with input from 50+ hiring partners' }
];

// Concrete step-by-step facts behind the AI-generated "Admission Steps" narrative — without this,
// the AI has no real process to describe and has to invent a generic one from scratch.
const ADMISSION_STEPS_SUBFIELDS = [
  { key: 'step_title', label: 'Step Title', type: 'text', placeholder: 'e.g. Submit Online Application' },
  { key: 'step_description', label: 'Step Description', type: 'textarea', placeholder: 'e.g. Fill the online application form with personal and academic details' }
];

// Real placement numbers behind the AI-generated "Placement Content" narrative — that field's own
// instructions already warn "do not invent statistics," but without this there was nothing for
// the AI to cite, so it either invented numbers anyway or wrote around them vaguely.
const PLACEMENT_STATS_SUBFIELDS = [
  { key: 'stat_label', label: 'Stat Label', type: 'text', placeholder: 'e.g. Average Package' },
  { key: 'stat_value', label: 'Stat Value', type: 'text', placeholder: 'e.g. ₹8 LPA' }
];

// Real exam format facts behind the AI-generated "Examination Content" narrative.
const EXAM_DETAILS_SUBFIELDS = [
  { key: 'detail_label', label: 'Detail Label', type: 'text', placeholder: 'e.g. Exam Mode' },
  { key: 'detail_value', label: 'Detail Value', type: 'text', placeholder: 'e.g. Online, Proctored' }
];

// Real partner-bank EMI terms behind the AI-generated "EMI Content" narrative (University only —
// course/specialization only ever show a plain emi_amount fact with no AI narrative around it).
const EMI_PARTNERS_SUBFIELDS = [
  { key: 'bank_name', label: 'Bank / Partner Name', type: 'text', placeholder: 'e.g. HDFC Bank' },
  { key: 'emi_terms', label: 'EMI Terms', type: 'text', placeholder: 'e.g. 0% interest, up to 12 months' }
];

export const schemas = {
  [PAGE_TYPES.UNIVERSITY]: {
    id: PAGE_TYPES.UNIVERSITY,
    title: 'University Page',
    sections: [
      {
        id: 'basic_info',
        title: 'Basic Info',
        icon: 'Info',
        fields: [
          { key: 'university_name', type: 'UNIVERSITY', label: 'University Name', placeholder: 'Search the university list…', required: true },
          { key: 'university_full_name', type: 'TEXT_INPUT', label: 'University Full Name', placeholder: 'e.g. Narsee Monjee Institute...' },
          { key: 'hero_description', type: 'TEXTAREA', label: 'Hero Short Description', placeholder: 'A short description of the university', required: true, rows: 3, aiAssist: { instructions: 'Write a 1-2 sentence hook that names the university and its flagship credential or mode of study. This is the first text a prospective student reads.' } },
          { key: 'hero_image', type: 'IMAGE', label: 'Hero Image', hint: 'Becomes the page\'s Featured Image on WordPress.' },
          { key: 'established_year', type: 'TEXT_INPUT', label: 'Established Year', placeholder: 'e.g. 1981' },
          { key: 'naac_grade', type: 'TEXT_INPUT', label: 'NAAC Grade', placeholder: 'e.g. NAAC A++' },
          { key: 'nirf_rank', type: 'TEXT_INPUT', label: 'NIRF Rank', placeholder: 'e.g. #45 (leave empty if not stated)' },
          { key: 'ugc_approved', type: 'TEXT_INPUT', label: 'UGC Approved', placeholder: 'e.g. UGC-DEB Approved' },
          { key: 'mode_of_learning', type: 'TEXT_INPUT', label: 'Mode of Learning', placeholder: 'e.g. 100% Online' },
          { key: 'starting_fee', type: 'TEXT_INPUT', label: 'Starting Fee', placeholder: 'e.g. ₹55,000' },
          { key: 'num_programs', type: 'TEXT_INPUT', label: 'Number of Programs', placeholder: 'e.g. 15+' }
        ]
      },
      {
        id: 'about',
        title: 'About the University',
        icon: 'GraduationCap',
        fields: [
          { key: 'about_heading', type: 'TEXT_INPUT', label: 'About Section Heading', placeholder: 'e.g. About NMIMS' },
          { key: 'about_additional_notes', type: 'TEXTAREA', label: 'Additional Notes', placeholder: 'Any extra facts about the university not captured elsewhere - the AI will use these when writing About Content', rows: 3 },
          { key: 'about_content', type: 'RICH_TEXT', label: 'About Content', placeholder: 'Detailed content about the university', required: true, aiAssist: { instructions: 'Write 2-3 short paragraphs introducing the university - its history, standing, and what makes it a credible choice for distance/online learners.' } }
        ]
      },
      {
        id: 'why_choose',
        title: 'Why Choose',
        icon: 'Star',
        fields: [
          { key: 'why_choose_heading', type: 'TEXT_INPUT', label: 'Why Choose Section Heading', placeholder: 'e.g. Why Choose NMIMS' },
          { key: 'why_choose_additional_notes', type: 'TEXTAREA', label: 'Additional Notes', placeholder: 'Any extra reasons or facts not captured elsewhere - the AI will use these when writing Why Choose Content', rows: 3 },
          { key: 'why_choose_content', type: 'RICH_TEXT', label: 'Why Choose Content', placeholder: 'Reasons to choose this university', aiAssist: { instructions: 'Write a short persuasive passage (2-3 short paragraphs or a tight bulleted list) on why a student should choose this university specifically, grounded only in the facts provided (accreditations, mode, fees, etc.).' } }
        ]
      },
      {
        id: 'facts',
        title: 'Facts',
        icon: 'CheckSquare',
        fields: [
          { key: 'facts_heading', type: 'TEXT_INPUT', label: 'Facts Section Heading', placeholder: 'e.g. Quick Facts' },
          { key: 'facts', type: 'REPEATER', label: 'Facts', subfields: [
            { key: 'fact_title', label: 'Fact Title', type: 'text', placeholder: 'e.g. Established' },
            { key: 'fact_description', label: 'Fact Description', type: 'text', placeholder: 'e.g. 1981' }
          ] }
        ]
      },
      {
        id: 'accreditations',
        title: 'Rankings & Accreditations',
        icon: 'Award',
        fields: [
          { key: 'accreditations_heading', type: 'TEXT_INPUT', label: 'Accreditations Section Heading', placeholder: 'e.g. Rankings & Accreditations' },
          { key: 'accreditation_paragraph', type: 'TEXTAREA', label: 'Accreditations Paragraph', rows: 3, placeholder: 'A short paragraph shown in the accreditations section' },
          { key: 'accreditations', type: 'REPEATER', label: 'Accreditations', subfields: [
            { key: 'body_name', label: 'Body Name', type: 'text', placeholder: 'e.g. NAAC' },
            { key: 'body_descriptor', label: 'Body Descriptor', type: 'text', placeholder: 'e.g. Grade' },
            { key: 'body_detail', label: 'Body Detail', type: 'text', placeholder: 'e.g. A++' }
          ] }
        ]
      },
      {
        id: 'programs',
        title: 'Programs',
        icon: 'Table',
        fields: [
          { key: 'programs_heading', type: 'TEXT_INPUT', label: 'Programs Section Heading', placeholder: 'e.g. Programs Offered' },
          { key: 'programs_intro', type: 'TEXT_INPUT', label: 'Programs Intro', placeholder: 'Short intro line above the programs table' },
          { key: 'programs_table', type: 'REPEATER', label: 'Programs', subfields: [
            { key: 'program_name', label: 'Program Name', type: 'text', placeholder: 'e.g. MBA in General Management' },
            { key: 'program_fee', label: 'Program Fee', type: 'text', placeholder: 'e.g. ₹1.5L' },
            { key: 'program_eligibility', label: 'Program Eligibility', type: 'textarea', placeholder: 'e.g. Graduation in any discipline' }
          ] }
        ]
      },
      {
        id: 'admission',
        title: 'Admission',
        icon: 'UserCheck',
        fields: [
          { key: 'admission_heading', type: 'TEXT_INPUT', label: 'Admission Section Heading', placeholder: 'e.g. Admission Process' },
          { key: 'admission_steps_list', type: 'REPEATER', label: 'Admission Steps List', subfields: ADMISSION_STEPS_SUBFIELDS },
          { key: 'admission_steps', type: 'RICH_TEXT', label: 'Admission Steps', placeholder: 'Describe the admission process, steps can be an ordered list', aiAssist: { instructions: 'Describe the admission process as a short ordered sequence of steps a prospective student needs to follow.' } },
          { key: 'admission_fee_note', type: 'TEXT_INPUT', label: 'Admission Fee Note', placeholder: 'e.g. ₹1,200/- one-time non-refundable' }
        ]
      },
      {
        id: 'emi',
        title: 'EMI',
        icon: 'Landmark',
        fields: [
          { key: 'emi_heading', type: 'TEXT_INPUT', label: 'EMI Section Heading', placeholder: 'e.g. EMI Options' },
          { key: 'emi_partners', type: 'REPEATER', label: 'EMI Partners', subfields: EMI_PARTNERS_SUBFIELDS },
          { key: 'emi_interest_rate_value', type: 'TEXT_INPUT', label: 'EMI Interest Rate', placeholder: 'e.g. 0% for no-cost EMI, or 12% p.a.' },
          { key: 'emi_additional_notes', type: 'TEXTAREA', label: 'Additional Notes', placeholder: 'Any extra EMI facts not captured above - the AI will use these when writing EMI Content', rows: 3 },
          { key: 'emi_content', type: 'RICH_TEXT', label: 'EMI Content', placeholder: 'Describe EMI plans and partner banks', aiAssist: { instructions: 'Explain the EMI options and partner banks available for fee payment, in plain reassuring terms, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'exam',
        title: 'Examination',
        icon: 'FileText',
        fields: [
          { key: 'exam_heading', type: 'TEXT_INPUT', label: 'Examination Section Heading', placeholder: 'e.g. Examination Pattern' },
          { key: 'exam_details', type: 'REPEATER', label: 'Exam Details', subfields: EXAM_DETAILS_SUBFIELDS },
          { key: 'exam_content', type: 'RICH_TEXT', label: 'Examination Content', placeholder: 'Describe the examination pattern', aiAssist: { instructions: 'Describe the examination pattern and format students can expect, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'faculty',
        title: 'Faculty',
        icon: 'Briefcase',
        fields: [
          { key: 'faculty_heading', type: 'TEXT_INPUT', label: 'Faculty Section Heading', placeholder: 'e.g. Meet Our Faculty' },
          { key: 'faculty_intro', type: 'TEXTAREA', label: 'Faculty Intro', placeholder: 'Short intro about the faculty', rows: 2, aiAssist: { instructions: 'Write a short 1-2 sentence introduction to the faculty section, grounded only in the facts provided.' } },
          { key: 'faculty_members', type: 'REPEATER', label: 'Faculty Members', subfields: [
            { key: 'member_name', label: 'Member Name', type: 'text', placeholder: 'e.g. Dr. Anita Rao' },
            { key: 'member_program', label: 'Member Program', type: 'text', placeholder: 'e.g. MBA Marketing' },
            { key: 'member_designation', label: 'Member Designation', type: 'text', placeholder: 'e.g. Professor' },
            { key: 'member_qualification', label: 'Member Qualification', type: 'text', placeholder: 'e.g. PhD, IIM Ahmedabad' }
          ] }
        ]
      },
      {
        id: 'placement',
        title: 'Placement',
        icon: 'BarChart3',
        fields: [
          { key: 'placement_heading', type: 'TEXT_INPUT', label: 'Placement Section Heading', placeholder: 'e.g. Placement Support' },
          { key: 'placement_stats', type: 'REPEATER', label: 'Placement Stats', subfields: PLACEMENT_STATS_SUBFIELDS },
          { key: 'hiring_partners', type: 'TEXTAREA', label: 'Top Hiring Partners', placeholder: 'Company names, separated by commas or one per line - e.g. Infosys, KPMG, Deloitte', rows: 2 },
          { key: 'placement_additional_notes', type: 'TEXTAREA', label: 'Additional Notes', placeholder: 'Any extra placement facts not captured above - the AI will use these when writing Placement Content', rows: 3 },
          { key: 'placement_content', type: 'RICH_TEXT', label: 'Placement Content', placeholder: 'Describe placement support and outcomes', aiAssist: { instructions: 'Describe placement support and outcomes in prose paragraphs, grounded only in the facts provided (do not invent statistics). Do not add a bulleted list of the placement stats: they are added below this text as a list when the page is published.' } }
        ]
      },
      {
        id: 'reviews_sec',
        title: 'Reviews',
        icon: 'MessageSquare',
        fields: [
          { key: 'reviews_heading', type: 'TEXT_INPUT', label: 'Reviews Section Heading', placeholder: 'e.g. Student Reviews' },
          { key: 'reviews', type: 'REPEATER', label: 'Reviews', subfields: REVIEWS_SUBFIELDS }
        ]
      },
      {
        id: 'faqs_sec',
        title: 'FAQs',
        icon: 'HelpCircle',
        fields: [
          { key: 'faqs_heading', type: 'TEXT_INPUT', label: 'FAQs Section Heading', placeholder: 'e.g. Frequently Asked Questions' },
          { key: 'faqs', type: 'REPEATER', label: 'FAQs', subfields: FAQS_SUBFIELDS }
        ]
      },
      {
        id: 'seo',
        title: 'SEO',
        icon: 'BookOpen',
        fields: [
          { key: 'seo_title', type: 'TEXT_INPUT', label: 'SEO Title', placeholder: 'e.g. NMIMS Distance Learning | DegreeBaba', aiAssist: { instructions: 'Write an SEO title (max 60 characters) that includes the university name and its most distinctive credential.' } },
          { key: 'meta_description', type: 'TEXTAREA', label: 'Meta Description', placeholder: 'A short SEO meta description', rows: 2, aiAssist: { instructions: 'Write an SEO meta description (max 155 characters) summarizing this page, optimized for search click-through, grounded only in the facts provided.' } }
        ]
      }
    ]
  },

  [PAGE_TYPES.COURSE]: {
    id: PAGE_TYPES.COURSE,
    title: 'Course Page',
    sections: [
      {
        id: 'basic_info',
        title: 'Basic Info',
        icon: 'Info',
        fields: [
          { key: 'program_name', type: 'TEXT_INPUT', label: 'Program Name', placeholder: 'e.g. MBA in General Management', required: true },
          { key: 'university_name', type: 'UNIVERSITY', label: 'University Name', placeholder: 'Search the university list…', required: true },
          { key: 'linked_university', type: 'SEARCHABLE_SELECT', directoryPageType: 'university', label: 'Linked University', placeholder: 'Search approved universities…' },
          { key: 'hero_description', type: 'TEXTAREA', label: 'Hero Short Description', placeholder: 'A short description of the course', required: true, rows: 3, aiAssist: { instructions: 'Write a 1-2 sentence hook naming the program and university, highlighting its most distinctive credential.' } },
          { key: 'hero_image', type: 'IMAGE', label: 'Hero Image', hint: 'Becomes the page\'s Featured Image on WordPress.' },
          { key: 'duration', type: 'TEXT_INPUT', label: 'Duration', placeholder: 'e.g. 2 Years' },
          { key: 'mode', type: 'TEXT_INPUT', label: 'Mode', placeholder: 'e.g. Online' },
          { key: 'naac_grade', type: 'TEXT_INPUT', label: 'NAAC Grade', placeholder: 'e.g. NAAC A++' },
          { key: 'nirf_rank_course', type: 'TEXT_INPUT', label: 'NIRF Rank', placeholder: 'e.g. #45 (leave empty if not stated)' },
          { key: 'ugc_status', type: 'TEXT_INPUT', label: 'UGC Status', placeholder: 'e.g. UGC-DEB Approved' },
          { key: 'total_fee', type: 'TEXT_INPUT', label: 'Total Fee', placeholder: 'e.g. ₹1.5L' },
          { key: 'starting_fee', type: 'TEXT_INPUT', label: 'Starting Fee', placeholder: 'e.g. ₹35,000' },
          { key: 'num_specializations', type: 'TEXT_INPUT', label: 'Number of Specializations', placeholder: 'e.g. 6' },
          { key: 'eligibility_summary', type: 'TEXT_INPUT', label: 'Eligibility Summary', placeholder: 'e.g. Graduation in any discipline' }
        ]
      },
      {
        id: 'about',
        title: 'About the Course',
        icon: 'GraduationCap',
        fields: [
          { key: 'about_heading', type: 'TEXT_INPUT', label: 'About Section Heading', placeholder: 'e.g. About the Program' },
          { key: 'about_content', type: 'RICH_TEXT', label: 'About Content', placeholder: 'Detailed content about the course', required: true, aiAssist: { instructions: 'Write 2-3 short paragraphs describing the course - what it covers, who it is for, and its key credential.' } }
        ]
      },
      {
        id: 'highlights',
        title: 'Highlights',
        icon: 'Star',
        fields: [
          { key: 'highlights_heading', type: 'TEXT_INPUT', label: 'Highlights Section Heading', placeholder: 'e.g. Program Highlights' },
          { key: 'highlights', type: 'REPEATER', label: 'Highlights', subfields: HIGHLIGHTS_SUBFIELDS }
        ]
      },
      {
        id: 'accreditations',
        title: 'Accreditations',
        icon: 'Award',
        fields: [
          { key: 'accreditations_heading', type: 'TEXT_INPUT', label: 'Accreditations Section Heading', placeholder: 'e.g. Accreditations' },
          { key: 'accreditation_paragraph', type: 'TEXTAREA', label: 'Accreditations Paragraph', rows: 3, placeholder: 'A short paragraph shown in the accreditations section' },
          // Keys match the course page's own ACF fields on WordPress, so these publish as they are.
          { key: 'course_accreditations', type: 'REPEATER', label: 'Accreditations', subfields: [
            { key: 'course_body_name', label: 'Body Name', type: 'text', placeholder: 'e.g. NAAC' },
            { key: 'course_body_descriptor', label: 'Grade / Status', type: 'text', placeholder: 'e.g. A+ Grade' },
            { key: 'course_body_detail', label: 'Description', type: 'textarea', rows: 2, placeholder: 'e.g. Accredited with A+ by the National Assessment and Accreditation Council' }
          ] }
        ]
      },
      {
        id: 'specializations',
        title: 'Specializations',
        icon: 'Table',
        fields: [
          { key: 'specializations_heading', type: 'TEXT_INPUT', label: 'Specializations Section Heading', placeholder: 'e.g. Available Specializations' },
          { key: 'specializations_intro', type: 'TEXTAREA', label: 'Specializations Intro', rows: 3, placeholder: 'A short intro shown above the list of specializations' },
          // Each specialization's fee. On WordPress a specialization row has only a name and one text
          // field, specialization_details, so that is where the fee goes.
          { key: 'specialization', type: 'REPEATER', label: 'Specializations', subfields: [
            { key: 'specialization_name', label: 'Specialization', type: 'text', placeholder: 'e.g. Data Science' },
            { key: 'specialization_details', label: 'Fee', type: 'text', placeholder: 'e.g. INR 24,750/- per semester' }
          ] }
        ]
      },
      {
        id: 'fee',
        title: 'Fee',
        icon: 'CreditCard',
        fields: [
          { key: 'fee_heading', type: 'TEXT_INPUT', label: 'Fee Section Heading', placeholder: 'e.g. Fee Structure' },
          { key: 'fee_plans', type: 'REPEATER', label: 'Fee Plans', subfields: [
            { key: 'plan_name', label: 'Plan Name', type: 'text', placeholder: 'e.g. Semester Plan' },
            { key: 'plan_amount', label: 'Plan Amount', type: 'text', placeholder: 'e.g. ₹35,000' },
            { key: 'plan_total', label: 'Plan Total', type: 'text', placeholder: 'e.g. ₹1,40,000' }
          ] },
          { key: 'emi_amount', type: 'TEXT_INPUT', label: 'EMI Amount', placeholder: 'e.g. 8,750 (the page adds ₹ and /month)' },
          { key: 'partner_banks', type: 'TEXTAREA', label: 'Partner Banks', rows: 2, placeholder: 'Banks / lenders for EMI or loans, separated by commas or one per line - e.g. HDFC Bank, Propelld' },
          // Published to program_validity (an older site's validity) - see wordpressAcf.js.
          { key: 'validity', type: 'TEXT_INPUT', label: 'Program Validity', placeholder: 'e.g. 4 Years' },
          { key: 'fee_structure_paragraph', type: 'TEXTAREA', label: 'Fee Structure Paragraph', rows: 3, placeholder: 'A short paragraph shown in the fee section' },
          { key: 'scholarship_facility', type: 'TEXTAREA', label: 'Scholarship', rows: 3, placeholder: 'Scholarships or fee relief, e.g. merit-based or for defence personnel (leave empty if none)' },
        ]
      },
      {
        id: 'eligibility',
        title: 'Eligibility',
        icon: 'CheckSquare',
        fields: [
          { key: 'eligibility_heading', type: 'TEXT_INPUT', label: 'Eligibility Section Heading', placeholder: 'e.g. Eligibility Criteria' },
          { key: 'eligibility_criteria_paragraph', type: 'TEXTAREA', label: 'Eligibility Criteria Paragraph', rows: 3, placeholder: 'A short paragraph shown in the eligibility section' },
          { key: 'eligibility_content', type: 'RICH_TEXT', label: 'Eligibility Content', placeholder: 'Describe eligibility requirements', required: true, aiAssist: { instructions: 'Describe the eligibility requirements for admission in plain, precise terms, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'admission',
        title: 'Admission',
        icon: 'UserCheck',
        fields: [
          { key: 'admission_heading', type: 'TEXT_INPUT', label: 'Admission Section Heading', placeholder: 'e.g. Admission Process' },
          { key: 'admission_steps_list', type: 'REPEATER', label: 'Admission Steps List', subfields: ADMISSION_STEPS_SUBFIELDS },
          { key: 'admission_steps', type: 'RICH_TEXT', label: 'Admission Steps', placeholder: 'Describe the admission process', aiAssist: { instructions: 'Describe the admission process as a short ordered sequence of steps a prospective student needs to follow.' } },
          { key: 'admission_fee_note', type: 'TEXT_INPUT', label: 'Admission Fee Note', placeholder: 'e.g. ₹1,200/- one-time non-refundable' }
        ]
      },
      {
        id: 'syllabus',
        title: 'Syllabus',
        icon: 'BookOpen',
        fields: [
          { key: 'syllabus_heading', type: 'TEXT_INPUT', label: 'Syllabus Section Heading', placeholder: 'e.g. Syllabus' },
          { key: 'syllabus_section_paragraph', type: 'TEXTAREA', label: 'Syllabus Section Paragraph', rows: 3, placeholder: 'A short paragraph shown in the syllabus section' },
          { key: 'syllabus_subjects', type: 'REPEATER', label: 'Syllabus Subjects', subfields: [
            { key: 'semester', label: 'Semester', type: 'text', placeholder: 'e.g. Semester I', autoDefault: 'semester' },
            { key: 'subjects', label: 'Subjects (one per line)', type: 'textarea', rows: 4, outputFormat: 'bullets', hint: 'Published as a bullet list - put each subject on its own line.', placeholder: 'Marketing Management\nFinancial Accounting\nBusiness Statistics' }
          ] },
          { key: 'syllabus_content', type: 'RICH_TEXT', label: 'Syllabus Content', placeholder: 'Describe the syllabus / subjects', required: true, aiAssist: { instructions: 'Summarize the syllabus/subjects covered in this course, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'placement',
        title: 'Placement',
        icon: 'BarChart3',
        fields: [
          { key: 'placement_heading', type: 'TEXT_INPUT', label: 'Placement Section Heading', placeholder: 'e.g. Placement Support' },
          { key: 'placement_stats', type: 'REPEATER', label: 'Placement Stats', subfields: PLACEMENT_STATS_SUBFIELDS },
          { key: 'hiring_partners', type: 'TEXTAREA', label: 'Top Hiring Partners', placeholder: 'Company names, separated by commas or one per line - e.g. Infosys, KPMG, Deloitte', rows: 2 },
          { key: 'placement_content', type: 'RICH_TEXT', label: 'Placement Content', placeholder: 'Describe placement support and outcomes', aiAssist: { instructions: 'Describe placement support and outcomes in prose paragraphs, grounded only in the facts provided (do not invent statistics). Do not add a bulleted list of the placement stats: they are added below this text as a list when the page is published.' } }
        ]
      },
      {
        id: 'jobs',
        title: 'Job Opportunities',
        icon: 'Briefcase',
        fields: [
          { key: 'jobs_heading', type: 'TEXT_INPUT', label: 'Jobs Section Heading', placeholder: 'e.g. Job Opportunities' },
          { key: 'job_roles_&_salary_paragraph', type: 'TEXTAREA', label: 'Job Roles & Salary Paragraph', rows: 3, placeholder: 'A short paragraph shown with the job roles and salaries' },
          { key: 'job_profiles', type: 'REPEATER', label: 'Job Profiles', subfields: JOB_PROFILES_SUBFIELDS }
        ]
      },
      {
        id: 'certificate',
        title: 'Certificate',
        icon: 'FileText',
        fields: [
          { key: 'certificate_validity', type: 'TEXT_INPUT', label: 'Certificate Validity', placeholder: 'e.g. Lifetime (leave empty if not stated)' },
          { key: 'certificate_description', type: 'TEXTAREA', label: 'Certificate Description', placeholder: 'Post-completion, enrolled students...', rows: 3, aiAssist: { instructions: 'Describe the certificate/credential awarded on completion, grounded only in the facts provided.' } },
          { key: 'certificate_image', type: 'IMAGE', label: 'Certificate Image', hint: 'A sample of the certificate students receive.' }
        ]
      },
      {
        id: 'reviews_sec',
        title: 'Reviews',
        icon: 'MessageSquare',
        fields: [
          { key: 'reviews', type: 'REPEATER', label: 'Reviews', subfields: REVIEWS_SUBFIELDS }
        ]
      },
      {
        id: 'faqs_sec',
        title: 'FAQs',
        icon: 'HelpCircle',
        fields: [
          { key: 'faqs_heading', type: 'TEXT_INPUT', label: 'FAQs Section Heading', placeholder: 'e.g. Frequently Asked Questions' },
          { key: 'faqs', type: 'REPEATER', label: 'FAQs', subfields: FAQS_SUBFIELDS }
        ]
      },
      {
        id: 'seo',
        title: 'SEO',
        icon: 'Landmark',
        fields: [
          { key: 'seo_title', type: 'TEXT_INPUT', label: 'SEO Title', placeholder: 'e.g. MBA in General Management | NMIMS', aiAssist: { instructions: 'Write an SEO title (max 60 characters) including the program name and university.' } },
          { key: 'meta_description', type: 'TEXTAREA', label: 'Meta Description', placeholder: 'A short SEO meta description', rows: 2, aiAssist: { instructions: 'Write an SEO meta description (max 155 characters) summarizing this page, optimized for search click-through, grounded only in the facts provided.' } }
        ]
      }
    ]
  },

  [PAGE_TYPES.SPECIALIZATION]: {
    id: PAGE_TYPES.SPECIALIZATION,
    title: 'Specialization Page',
    sections: [
      {
        id: 'basic_info',
        title: 'Basic Info',
        icon: 'Info',
        fields: [
          { key: 'spec_name', type: 'TEXT_INPUT', label: 'Specialization Name', placeholder: 'e.g. MBA in Marketing Management', required: true },
          { key: 'university_name', type: 'UNIVERSITY', label: 'University Name', placeholder: 'Search the university list…', required: true },
          { key: 'linked_university', type: 'SEARCHABLE_SELECT', directoryPageType: 'university', label: 'Linked University', placeholder: 'Search approved universities…' },
          { key: 'linked_course', type: 'SEARCHABLE_SELECT', directoryPageType: 'course', scopedByFieldKey: 'linked_university', label: 'Linked Course', placeholder: 'Search approved courses…' },
          { key: 'specialization_hero_description', type: 'TEXTAREA', label: 'Hero Short Description', placeholder: 'A short description of the specialization', rows: 3, aiAssist: { instructions: 'Write a 1-2 sentence hook naming the specialization and the university, and what this specialization prepares a student for. This is the first text a prospective student reads.' } },
          { key: 'hero_image', type: 'IMAGE', label: 'Hero Image', hint: 'Becomes the page\'s Featured Image on WordPress.' },
          { key: 'duration', type: 'TEXT_INPUT', label: 'Duration', placeholder: 'e.g. 2 Years' },
          { key: 'mode', type: 'TEXT_INPUT', label: 'Mode', placeholder: 'e.g. Online' },
          { key: 'naac_grade', type: 'TEXT_INPUT', label: 'NAAC Grade', placeholder: 'e.g. NAAC A++' },
          { key: 'ugc_status', type: 'TEXT_INPUT', label: 'UGC Status', placeholder: 'e.g. UGC-DEB Approved' },
          { key: 'total_fee', type: 'TEXT_INPUT', label: 'Total Fee', placeholder: 'e.g. ₹1,96,000', required: true },
          { key: 'eligibility_summary', type: 'TEXT_INPUT', label: 'Eligibility Summary', placeholder: 'e.g. Graduation in any discipline' }
        ]
      },
      {
        id: 'about',
        title: 'About the Specialization',
        icon: 'GraduationCap',
        fields: [
          { key: 'about_heading', type: 'TEXT_INPUT', label: 'About Section Heading', placeholder: 'e.g. About This Specialization' },
          { key: 'about_content', type: 'RICH_TEXT', label: 'About Content', placeholder: 'Full description of the specialization', required: true, aiAssist: { instructions: 'Write 2-3 short paragraphs describing this specialization track - what it covers and why it is valuable, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'highlights',
        title: 'Highlights',
        icon: 'Star',
        fields: [
          { key: 'highlights_heading', type: 'TEXT_INPUT', label: 'Highlights Section Heading', placeholder: 'e.g. Program Highlights' },
          { key: 'highlights', type: 'REPEATER', label: 'Highlights', subfields: HIGHLIGHTS_SUBFIELDS }
        ]
      },
      {
        id: 'eligibility',
        title: 'Eligibility',
        icon: 'CheckSquare',
        fields: [
          { key: 'eligibility_heading', type: 'TEXT_INPUT', label: 'Eligibility Section Heading', placeholder: 'e.g. Eligibility Criteria' },
          { key: 'eligibility_criteria_paragraph', type: 'TEXTAREA', label: 'Eligibility Criteria Paragraph', rows: 3, placeholder: 'A short paragraph shown in the eligibility section' },
          { key: 'eligibility_content', type: 'RICH_TEXT', label: 'Eligibility Content', placeholder: 'Describe eligibility requirements', required: true, aiAssist: { instructions: 'Describe the eligibility requirements for admission in plain, precise terms, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'fee',
        title: 'Fee',
        icon: 'CreditCard',
        fields: [
          { key: 'fee_heading', type: 'TEXT_INPUT', label: 'Fee Section Heading', placeholder: 'e.g. Fee Structure' },
          { key: 'fee_plans', type: 'REPEATER', label: 'Fee Plans', subfields: [
            { key: 'plan_name', label: 'Plan Name', type: 'text', placeholder: 'e.g. Semester Plan' },
            { key: 'plan_amount', label: 'Plan Amount', type: 'text', placeholder: 'e.g. ₹35,000' },
            { key: 'plan_total', label: 'Plan Total', type: 'text', placeholder: 'e.g. ₹1,40,000' }
          ] },
          { key: 'emi_amount', type: 'TEXT_INPUT', label: 'EMI Amount', placeholder: 'e.g. 8,750 (the page adds ₹ and /month)', required: true },
          { key: 'validity', type: 'TEXT_INPUT', label: 'Program Validity', placeholder: 'e.g. 4 Years' },
          { key: 'partner_banks', type: 'TEXTAREA', label: 'Partner Banks', rows: 2, placeholder: 'Banks / lenders for EMI or loans, separated by commas or one per line - e.g. HDFC Bank, Propelld' },
          { key: 'fee_section_paragraph', type: 'TEXTAREA', label: 'Fee Section Paragraph', rows: 3, placeholder: 'A short paragraph shown in the fee section' }
        ]
      },
      {
        id: 'other_specs',
        title: 'Other Specializations',
        icon: 'Table',
        fields: [
          { key: 'other_specs_heading', type: 'TEXT_INPUT', label: 'Other Specializations Section Heading', placeholder: 'e.g. Other Specializations & Fees' },
          { key: 'other_specializations_section_paragraph', type: 'TEXTAREA', label: 'Other Specializations Paragraph', rows: 3, placeholder: 'A short paragraph shown above the other specializations' },
          { key: 'other_specs', type: 'REPEATER', label: 'Other Specializations', subfields: [
            { key: 'other_spec_name', label: 'Specialization Name', type: 'text', placeholder: 'e.g. MBA in Finance' },
            { key: 'other_spec_fee', label: 'Fee Per Semester', type: 'text', placeholder: 'e.g. ₹55,000' }
          ] }
        ]
      },
      {
        id: 'syllabus',
        title: 'Syllabus',
        icon: 'BookOpen',
        fields: [
          { key: 'syllabus_heading', type: 'TEXT_INPUT', label: 'Syllabus Section Heading', placeholder: 'e.g. Syllabus' },
          { key: 'syllabus_section_paragraph', type: 'TEXTAREA', label: 'Syllabus Section Paragraph', rows: 3, placeholder: 'A short paragraph shown in the syllabus section' },
          { key: 'syllabus_subjects', type: 'REPEATER', label: 'Syllabus Subjects', subfields: [
            { key: 'semester', label: 'Semester', type: 'text', placeholder: 'e.g. Semester I', autoDefault: 'semester' },
            { key: 'subjects', label: 'Subjects (one per line)', type: 'textarea', rows: 4, outputFormat: 'bullets', hint: 'Published as a bullet list - put each subject on its own line.', placeholder: 'Marketing Management\nFinancial Accounting\nBusiness Statistics' }
          ] },
          { key: 'syllabus_content', type: 'RICH_TEXT', label: 'Syllabus Content', placeholder: 'Describe subjects covered per semester', required: true, aiAssist: { instructions: 'Summarize the subjects covered per semester in this specialization, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'exam',
        title: 'Examination',
        icon: 'FileText',
        fields: [
          { key: 'exam_heading', type: 'TEXT_INPUT', label: 'Examination Section Heading', placeholder: 'e.g. Examination Pattern' },
          { key: 'exam_details', type: 'REPEATER', label: 'Exam Details', subfields: EXAM_DETAILS_SUBFIELDS },
          { key: 'exam_content', type: 'RICH_TEXT', label: 'Examination Content', placeholder: 'Describe the examination pattern', aiAssist: { instructions: 'Describe the examination pattern and format students can expect, grounded only in the facts provided.' } }
        ]
      },
      {
        id: 'admission',
        title: 'Admission Process',
        icon: 'UserCheck',
        fields: [
          { key: 'admission_heading', type: 'TEXT_INPUT', label: 'Admission Section Heading', placeholder: 'e.g. Admission Process' },
          { key: 'admission_steps_list', type: 'REPEATER', label: 'Admission Steps List', subfields: ADMISSION_STEPS_SUBFIELDS },
          { key: 'admission_steps', type: 'RICH_TEXT', label: 'Admission Steps', placeholder: 'Describe the admission process', required: true, aiAssist: { instructions: 'Describe the admission process as a short ordered sequence of steps a prospective student needs to follow.' } },
          { key: 'admission_fee_note', type: 'TEXT_INPUT', label: 'Admission Fee Note', placeholder: 'e.g. ₹1,200/- one-time non-refundable' }
        ]
      },
      {
        id: 'placement',
        title: 'Placement',
        icon: 'BarChart3',
        fields: [
          { key: 'placement_heading', type: 'TEXT_INPUT', label: 'Placement Section Heading', placeholder: 'e.g. Placement Support' },
          { key: 'placement_stats', type: 'REPEATER', label: 'Placement Stats', subfields: PLACEMENT_STATS_SUBFIELDS },
          { key: 'hiring_partners', type: 'TEXTAREA', label: 'Top Hiring Partners', placeholder: 'Company names, separated by commas or one per line - e.g. Infosys, KPMG, Deloitte', rows: 2 },
          { key: 'placement_content', type: 'RICH_TEXT', label: 'Placement Content', placeholder: 'Describe placement support and outcomes', aiAssist: { instructions: 'Describe placement support and outcomes in prose paragraphs, grounded only in the facts provided (do not invent statistics). Do not add a bulleted list of the placement stats: they are added below this text as a list when the page is published.' } }
        ]
      },
      {
        id: 'jobs',
        title: 'Job Opportunities',
        icon: 'Briefcase',
        fields: [
          { key: 'jobs_heading', type: 'TEXT_INPUT', label: 'Jobs Section Heading', placeholder: 'e.g. Job Opportunities' },
          { key: 'job_profiles_section_paragraph', type: 'TEXTAREA', label: 'Job Profiles Section Paragraph', rows: 3, placeholder: 'A short paragraph shown with the job profiles' },
          { key: 'job_profiles', type: 'REPEATER', label: 'Job Profiles', subfields: JOB_PROFILES_SUBFIELDS }
        ]
      },
      {
        id: 'certificate',
        title: 'Certificate',
        icon: 'Award',
        fields: [
          { key: 'certificate_heading', type: 'TEXT_INPUT', label: 'Certificate Section Heading', placeholder: 'e.g. Certificate' },
          { key: 'certificate_description', type: 'TEXTAREA', label: 'Certificate Description', placeholder: 'Post-completion, enrolled students...', rows: 3, aiAssist: { instructions: 'Describe the certificate/credential awarded on completion, grounded only in the facts provided.' } },
          { key: 'certificate_image', type: 'IMAGE', label: 'Certificate Image', hint: 'A sample of the certificate students receive.' }
        ]
      },
      {
        id: 'reviews_sec',
        title: 'Reviews',
        icon: 'MessageSquare',
        fields: [
          { key: 'reviews', type: 'REPEATER', label: 'Reviews', subfields: REVIEWS_SUBFIELDS }
        ]
      },
      {
        id: 'faqs_sec',
        title: 'FAQs',
        icon: 'HelpCircle',
        fields: [
          { key: 'faqs_heading', type: 'TEXT_INPUT', label: 'FAQs Section Heading', placeholder: 'e.g. Frequently Asked Questions' },
          { key: 'faqs', type: 'REPEATER', label: 'FAQs', subfields: FAQS_SUBFIELDS }
        ]
      },
      {
        id: 'seo',
        title: 'SEO',
        icon: 'Landmark',
        fields: [
          { key: 'seo_title', type: 'TEXT_INPUT', label: 'SEO Title', placeholder: 'e.g. MBA in Marketing Management | NMIMS', aiAssist: { instructions: 'Write an SEO title (max 60 characters) including the specialization name and university.' } },
          { key: 'meta_description', type: 'TEXTAREA', label: 'Meta Description', placeholder: 'A short SEO meta description', rows: 2, aiAssist: { instructions: 'Write an SEO meta description (max 155 characters) summarizing this page, optimized for search click-through, grounded only in the facts provided.' } }
        ]
      }
    ]
  },
  // Blog posts and category pages (see config/summaryPages.js): made from an uploaded Word file.
  [PAGE_TYPES.BLOG]: {
    id: PAGE_TYPES.BLOG,
    title: 'Blog Post',
    sections: [
      {
        id: 'summary',
        title: 'Page Summary',
        icon: 'FileText',
        description: 'The 4-5 short bullet points shown at the top of the page, written from the uploaded document.',
        fields: [
          { key: 'complete_page_summary', type: 'RICH_TEXT', label: 'Complete Page Summary', placeholder: '4-5 short bullet points', aiAssist: { instructions: 'You are an expert content writer for an education platform. Read the raw text of a Blog or Category page and generate an engaging Complete Page Summary placed at the top of the page. It must be highly appealing and optimised for short attention spans: exactly 4-5 key bullet points, each extremely brief. Return only a raw HTML <ul> with <li> items.' } }
        ]
      },
      {
        id: 'seo',
        title: 'Search Result',
        icon: 'BarChart3',
        description: 'How the page appears in Google. The SEO title is also the page title on WordPress.',
        fields: [
          { key: 'seo_title', type: 'TEXT_INPUT', label: 'SEO Title', placeholder: '50-60 characters, keyword-rich', aiAssist: { instructions: 'Write a compelling, keyword-rich SEO title of 50-60 characters (max 60 characters).' } },
          { key: 'meta_description', type: 'TEXTAREA', label: 'Meta Description', placeholder: '140-160 characters that make someone click', rows: 3, aiAssist: { instructions: 'Write a meta description of 140-160 characters (max 160 characters): a search snippet that drives clicks.' } }
        ]
      },
      {
        id: 'reading',
        title: 'Reading Time',
        icon: 'BookOpen',
        description: 'Calculated from the document\'s word count (200 words a minute).',
        fields: [
          { key: 'reading_time', type: 'TEXT_INPUT', label: 'Reading Time', placeholder: 'e.g. 6 min read' }
        ]
      }
    ]
  },
  [PAGE_TYPES.CATEGORY]: {
    id: PAGE_TYPES.CATEGORY,
    title: 'Category Page',
    sections: [
      {
        id: 'summary',
        title: 'Page Summary',
        icon: 'FileText',
        description: 'The 4-5 short bullet points shown at the top of the page, written from the uploaded document.',
        fields: [
          { key: 'complete_page_summary', type: 'RICH_TEXT', label: 'Complete Page Summary', placeholder: '4-5 short bullet points', aiAssist: { instructions: 'You are an expert content writer for an education platform. Read the raw text of a Blog or Category page and generate an engaging Complete Page Summary placed at the top of the page. It must be highly appealing and optimised for short attention spans: exactly 4-5 key bullet points, each extremely brief. Return only a raw HTML <ul> with <li> items.' } }
        ]
      },
      {
        id: 'seo',
        title: 'Search Result',
        icon: 'BarChart3',
        description: 'How the page appears in Google. The SEO title is also the page title on WordPress.',
        fields: [
          { key: 'seo_title', type: 'TEXT_INPUT', label: 'SEO Title', placeholder: '50-60 characters, keyword-rich', aiAssist: { instructions: 'Write a compelling, keyword-rich SEO title of 50-60 characters (max 60 characters).' } },
          { key: 'meta_description', type: 'TEXTAREA', label: 'Meta Description', placeholder: '140-160 characters that make someone click', rows: 3, aiAssist: { instructions: 'Write a meta description of 140-160 characters (max 160 characters): a search snippet that drives clicks.' } }
        ]
      }
    ]
  }
};

// Every scalar/rich-text field is required by default; SEO fields are exempt since they're fully
// AI-generated from the rest of the page's data rather than typed by the writer, and "additional
// notes" fields are exempt since they exist purely as an optional catch-all for facts that don't
// fit a structured repeater - forcing them required would defeat that purpose.
// REPEATER fields (Highlights, Reviews, FAQs, Job Profiles, etc.) are never forced required here:
// how many of these a real institution/course actually has varies and can legitimately be zero
// (a brand-new course may have no reviews yet, a university may have no FAQs written), so a
// blanket minimum count would block otherwise-complete drafts. Applied here (once, on the schema
// objects themselves) rather than hand-set per field so it can't drift as fields are added, and
// so the UI (asterisks, "Required Fields" badges) stays in sync for free.
const OPTIONAL_FIELD_KEYS = new Set([
  'seo_title', 'meta_description',
  'about_additional_notes', 'why_choose_additional_notes', 'emi_additional_notes', 'placement_additional_notes',
  // Shown as company chips on the page when filled; many programs don't name any.
  'hiring_partners',
  // Values and extras WordPress shows only when the document gives them.
  'nirf_rank', 'nirf_rank_course', 'emi_interest_rate_value', 'partner_banks', 'scholarship_facility', 'certificate_validity',
  // Specialization hero: AI-written, but drafts made before it existed don't have it.
  'specialization_hero_description',
  // Section paragraphs and a few extras the WordPress course/specialization pages show, typed in by
  // hand when there's something to say - never required, never AI-written.
  'fee_heading', 'validity', 'accreditation_paragraph', 'eligibility_criteria_paragraph', 'fee_structure_paragraph',
  'fee_section_paragraph', 'job_roles_&_salary_paragraph', 'job_profiles_section_paragraph',
  'other_specializations_section_paragraph', 'syllabus_section_paragraph'
]);

Object.values(schemas).forEach(schema => {
  schema.sections.forEach(section => {
    section.fields.forEach(field => {
      // Images are optional: a page publishes without them (nothing uploaded -> nothing sent).
      field.required = field.type !== 'REPEATER' && field.type !== 'IMAGE' && !OPTIONAL_FIELD_KEYS.has(field.key);
    });
  });
});

// University pages arrive from the content team with every section already written (the
// University Page docs), so interns may type or paste into the AI fields there too - the AI fills
// only the ones left empty ("Generate Empty Fields"). On course and specialization pages the AI
// writes these fields and they stay locked for interns unless a Senior turns on "Intern AI Edit".
// Read by canEditField (src/utils/permissions.js) and canEditFieldServer, so both agree.
schemas[PAGE_TYPES.UNIVERSITY].sections.forEach(section => {
  section.fields.forEach(field => {
    if (field.aiAssist) field.internWritable = true;
  });
});

// Blog and category pages: the AI writes every field from the uploaded document at once, and the
// team then edits all of them - the intern who uploaded it included. Every field is needed to
// publish (the SEO title is the page's title on WordPress).
[PAGE_TYPES.BLOG, PAGE_TYPES.CATEGORY].forEach(pageType => {
  schemas[pageType].sections.forEach(section => {
    section.fields.forEach(field => {
      field.required = true;
      if (field.aiAssist) field.internWritable = true;
    });
  });
});

// Derive display metadata (field counts) directly from the schemas above so it can never drift
const countFields = (schema) => schema.sections.reduce((sum, sec) => sum + sec.fields.length, 0);

export const SCHEMA_DETAILS = {
  [PAGE_TYPES.UNIVERSITY]: {
    id: PAGE_TYPES.UNIVERSITY,
    title: 'University Page',
    fieldCount: countFields(schemas[PAGE_TYPES.UNIVERSITY]),
    estimatedTime: '35 mins'
  },
  [PAGE_TYPES.COURSE]: {
    id: PAGE_TYPES.COURSE,
    title: 'Course Page',
    fieldCount: countFields(schemas[PAGE_TYPES.COURSE]),
    estimatedTime: '35 mins'
  },
  [PAGE_TYPES.SPECIALIZATION]: {
    id: PAGE_TYPES.SPECIALIZATION,
    title: 'Specialization Page',
    fieldCount: countFields(schemas[PAGE_TYPES.SPECIALIZATION]),
    estimatedTime: '35 mins'
  },
  // Made from an uploaded document rather than started blank: the Create tab shows one "Blog /
  // Category Summary" card for both (summaryPage), not a card each.
  [PAGE_TYPES.BLOG]: {
    id: PAGE_TYPES.BLOG,
    title: 'Blog Post',
    fieldCount: countFields(schemas[PAGE_TYPES.BLOG]),
    estimatedTime: '5 mins',
    summaryPage: true
  },
  [PAGE_TYPES.CATEGORY]: {
    id: PAGE_TYPES.CATEGORY,
    title: 'Category Page',
    fieldCount: countFields(schemas[PAGE_TYPES.CATEGORY]),
    estimatedTime: '5 mins',
    summaryPage: true
  }
};

export const getIcon = (name) => {
  const icons = { Info, BarChart3, HelpCircle, GraduationCap, Award, CheckSquare, FileText, CreditCard, Landmark, Table, BookOpen, UserCheck, Briefcase, Star, MessageSquare };
  return icons[name] || Info;
};

// Generates the initial form state based on the selected schema
export const getInitialState = (pageType) => {
  const schema = schemas[pageType];
  if (!schema) return {};

  const state = {
    page_type: pageType
  };

  schema.sections.forEach(section => {
    section.fields.forEach(field => {
      state[field.key] = field.type === 'REPEATER' ? [] : '';
    });
  });

  return state;
};

// --- Output formatting helpers -------------------------------------------------------------------
// Shared by the editor UI (src/App.jsx, src/components/FieldTypes.jsx) and by transformToACF below
// - which also runs server-side when publishing/exporting - so what the writer sees and what
// actually gets published can't drift apart.

// Section headings ("About Section Heading", "FAQs Section Heading", ...) are all keyed *_heading.
export const isHeadingFieldKey = (key) => /(^|_)heading$/.test(key);

// Capitalizes the first letter of every word ("about the program" -> "About The Program"). Only
// lowercase letters at a word start are touched, so acronyms/proper nouns already typed in caps
// (MBA, FAQs, NMIMS) are left exactly as written. Apostrophes deliberately don't start a "word"
// ("student's" must not become "Student'S").
export const toTitleCase = (str) => String(str).replace(/(^|[\s(\-/])([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());

// Returns a copy of formData with every heading field title-cased. Non-heading keys, non-string
// values and untouched headings are passed through as-is (same references where possible).
export const normalizeHeadingFields = (formData) => {
  if (!formData) return formData;
  let changed = false;
  const out = { ...formData };
  Object.keys(out).forEach(key => {
    if (isHeadingFieldKey(key) && typeof out[key] === 'string') {
      const next = toTitleCase(out[key]);
      if (next !== out[key]) { out[key] = next; changed = true; }
    }
  });
  return changed ? out : formData;
};

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];

// "Semester I", "Semester II", ... by zero-based position. Past XX (never in practice) falls back
// to plain digits rather than inventing a longer numeral.
export const defaultSemesterLabel = (index) => `Semester ${ROMAN_NUMERALS[index] || index + 1}`;

// Matches only labels this app itself would generate ("Semester IV") - used to renumber after a
// row is removed without ever touching a label the writer typed by hand ("Semester 1", "Term A").
export const isGeneratedSemesterLabel = (value) => /^Semester [IVXLC]+$/.test(String(value || '').trim());

// Splits a pasted/typed list of subjects into individual items. Multiple lines -> one item per
// line (commas inside a line are kept: "Research Methods, Applied" stays one subject). A single
// line -> split on commas/semicolons/bullet characters, which is how these were entered before
// ("Marketing Management, Financial Accounting, Business Statistics"). Leading bullet/number
// markers pasted from a doc ("● ", "- ", "1. ") are stripped.
export const splitSubjectItems = (text) => {
  const raw = String(text || '').replace(/\r/g, '').trim();
  if (!raw) return [];
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  const pieces = lines.length > 1 ? lines : lines[0].split(/[,;•●◦▪‣]/);
  return pieces
    .map(p => p.replace(/^\s*(?:[•●◦▪‣*-]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
};

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// "A\nB\nC" -> "<ul><li>A</li><li>B</li><li>C</li></ul>". Already-HTML input (contains <li>) is
// returned untouched so re-exporting an already-converted value can't double-wrap it.
export const toBulletListHtml = (text) => {
  if (/<li[\s>]/i.test(String(text || ''))) return String(text);
  const items = splitSubjectItems(text);
  if (!items.length) return '';
  return `<ul>${items.map(i => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`;
};

// Inverse of toBulletListHtml, used when hand-edited JSON (which holds the exported HTML) is merged
// back into the editor, whose Subjects box is plain text - one subject per line.
export const bulletListHtmlToText = (html) => {
  const str = String(html || '');
  if (!/<li[\s>]/i.test(str)) return str;
  const items = [...str.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map(m => m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim());
  return items.filter(Boolean).join('\n');
};

// Returns true if a repeater row has real content. A sub-field marked `autoDefault` (the
// pre-filled "Semester I" label) doesn't count on its own - otherwise adding a row would instantly
// make it "filled", and an untouched row would be exported/validated as if the writer had used it.
const isRowFilled = (row, subfields) => Object.entries(row || {}).some(([k, v]) => {
  if (subfields && subfields.some(sf => sf.key === k && sf.autoDefault)) return false;
  return v !== undefined && String(v).trim() !== '';
});

// Cleans a repeater array down to non-empty rows, normalized to the sub-field keys. Fills in
// default semester labels for rows whose label was left blank, and renders bullet-format
// sub-fields (Syllabus "Subjects") as an HTML list.
const cleanRepeater = (rows = [], subfields) => {
  return rows
    .filter(row => isRowFilled(row, subfields))
    .map((row, index) => {
      const cleaned = {};
      subfields.forEach(sf => {
        let value = row[sf.key] || '';
        if (sf.autoDefault === 'semester' && !String(value).trim()) value = defaultSemesterLabel(index);
        if (sf.outputFormat === 'bullets') value = toBulletListHtml(value);
        cleaned[sf.key] = value;
      });
      return cleaned;
    });
};

// ── Syllabus Section Paragraph: the intro shown above the semesters ──────────────────────────────
// The Micro App fills it from Syllabus Content: everything before the first <h3>/<h4> "Year…" or
// "Semester…" heading. When the semesters are marked any other way (bold "Semester 1" lines,
// "Semester I: …" paragraphs, "Core Courses" headings, lists only), it takes every paragraph - or,
// with no paragraphs at all, the whole syllabus as one line - so the page showed the syllabus twice.
const SYLLABUS_BLOCK_LABEL = /^\s*(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|[4-8]th)\s+(?:semester|sem|year|term|trimester)\b|(?:semester|sem|year|term|trimester)\s*[-–:.]?\s*(?:\d+|[ivx]+|one|two|three|four|five|six|seven|eight)\b)/i;
const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
export const plainTextOf = (html) => String(html || '').replace(/<[^>]+>/g, ' ')
  .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e) => HTML_ENTITIES[e]).replace(/\s+/g, ' ').trim();

// The paragraphs of a syllabus before its first semester / year / subject group, as plain text
// (one blank line between paragraphs). '' when it starts straight with the semesters.
export function syllabusIntroFrom(html) {
  const paras = [];
  for (const m of String(html || '').matchAll(/<(p|h[1-6]|ul|ol|table)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (m[1].toLowerCase() !== 'p') break;
    const text = plainTextOf(m[2]);
    if (!text) continue;
    if (SYLLABUS_BLOCK_LABEL.test(text)) break;
    // A short, all-bold line: a title before the intro (skipped), or a group label after it (stop).
    if (text.length <= 80 && /^\s*<(strong|b)\b[^>]*>[\s\S]*<\/\1>\s*:?\s*$/i.test(m[2])) {
      if (paras.length) break;
      continue;
    }
    paras.push(text);
  }
  return paras.join('\n\n');
}

// A Syllabus Section Paragraph copied out of the draft's own Syllabus Content but running past its
// intro (into the semesters and subjects) is cut back to the intro - or emptied when the syllabus
// has none. One written separately, or already just the intro, is returned as it is.
export function repairSyllabusIntro(paragraph, syllabusContent) {
  const text = plainTextOf(paragraph);
  if (!text || typeof paragraph !== 'string' || !plainTextOf(syllabusContent)) return paragraph;
  const content = plainTextOf(syllabusContent).toLowerCase();
  const chunks = paragraph.split(/\n\s*\n/).map(plainTextOf).filter(Boolean);
  if (!chunks.every(chunk => content.includes(chunk.toLowerCase()))) return paragraph;
  const intro = syllabusIntroFrom(syllabusContent);
  return plainTextOf(intro).length < text.length ? intro : paragraph;
}

// Applied once when an existing draft is opened: title-cases headings (see normalizeHeadingFields)
// and gives any syllabus row that has subjects but no semester label its default "Semester I/II/...".
// New rows already get their label at creation time (RepeaterBuilder); this only catches drafts
// written before that existed. Rows are numbered by position among the rows that actually have
// content, matching what cleanRepeater exports.
export const normalizeLoadedFormData = (formData, pageType) => {
  if (!formData) return formData;
  const schema = schemas[pageType];
  // Drafts imported from the Micro App before its "&amp;" was decoded (textEntities.js).
  let out = normalizeHeadingFields(repairEntities(formData, schema));
  if (!schema) return out;
  // Drafts imported from the Micro App before the intro was cut back (repairSyllabusIntro).
  if (out.syllabus_section_paragraph) {
    const intro = repairSyllabusIntro(out.syllabus_section_paragraph, out.syllabus_content);
    if (intro !== out.syllabus_section_paragraph) out = { ...out, syllabus_section_paragraph: intro };
  }

  schema.sections.forEach(sec => sec.fields.forEach(field => {
    if (field.type !== 'REPEATER' || !Array.isArray(out[field.key])) return;
    const labelField = field.subfields.find(sf => sf.autoDefault === 'semester');
    if (!labelField) return;

    let filledSoFar = 0;
    let changed = false;
    const rows = out[field.key].map(row => {
      if (!isRowFilled(row, field.subfields)) return row;
      const index = filledSoFar++;
      if (String(row[labelField.key] || '').trim()) return row;
      changed = true;
      return { ...row, [labelField.key]: defaultSemesterLabel(index) };
    });
    if (changed) out = { ...out, [field.key]: rows };
  }));
  return out;
};

// Strips tags rather than exact-matching a specific empty serialization like '<p></p>' — TipTap
// can produce other blank forms (e.g. '<p></p><p></p>' from multiple empty lines, or '<p><br></p>')
// that an exact string match would miss, silently treating a visually-blank field as "already
// filled" (this exact helper is reused server-side by batchGenerate.js's onlyEmpty filter).
export const isRichTextEmpty = (val) => {
  if (!val) return true;
  const textOnly = val.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  return textOnly === '';
};

// Transforms the state into the flat ACF-matching JSON payload (field keys match the WP ACF config exactly)
// `schema`: defaults to the built-in one; pass withCustomFields(...)[pageType] (fieldSettings.js) to
// include the fields an Admin added. An added field is left out while it's empty: it may point at a
// WordPress field someone already filled in by hand on pages published earlier, and sending a blank
// would wipe that on the next Re-publish.
export const transformToACF = (draftState, pageType, schema = schemas[pageType]) => {
  if (!schema) return {};

  // A draft published without being opened since it was imported still has its text encoded.
  const state = repairEntities(draftState, schema);
  const output = {};

  schema.sections.forEach(section => {
    section.fields.forEach(field => {
      if (field.custom && !fieldHasContent(state, field)) return;
      if (field.type === 'REPEATER') {
        output[field.key] = cleanRepeater(state[field.key], field.subfields);
      } else if (isHeadingFieldKey(field.key)) {
        output[field.key] = toTitleCase(state[field.key] || '');
      } else {
        output[field.key] = state[field.key] || '';
      }
    });
  });
  // A draft published without being opened since the Micro App filled it (see normalizeLoadedFormData).
  if (output.syllabus_section_paragraph) {
    output.syllabus_section_paragraph = repairSyllabusIntro(output.syllabus_section_paragraph, state.syllabus_content);
  }

  return output;
};

const fieldHasContent = (state, field) => {
  if (field.type === 'REPEATER') return (state[field.key] || []).some(row => isRowFilled(row, field.subfields));
  if (field.type === 'RICH_TEXT') return !isRichTextEmpty(state[field.key]);
  return !!state[field.key] && String(state[field.key]).trim() !== '';
};

// Checks whether a single field satisfies its "required" rule
const fieldPasses = (state, field) => {
  // A university counts once it's one from the shared list, not just a typed name.
  if (field.type === 'UNIVERSITY') return !!universityIdOf(state) && String(state[field.key] ?? '').trim() !== '';
  if (field.type === 'REPEATER') {
    const rows = (state[field.key] || []).filter(row => isRowFilled(row, field.subfields));
    return rows.length >= (field.minItems || 1);
  }
  if (field.type === 'RICH_TEXT') {
    return !isRichTextEmpty(state[field.key]);
  }
  return !!state[field.key] && String(state[field.key]).trim() !== '';
};

const requiredMessage = (state, field, section) =>
  field.type === 'UNIVERSITY' && isUniversityUnmatched(state)
    ? `"${field.label}" must be picked from the list - "${state[field.key]}" isn't matched to it yet (${section.title}).`
    : `"${field.label}" is required (${section.title}).`;

// Validates the state and returns an object: { isValid: boolean, errors: string[], invalidFields: Record<string, boolean> }
// Options: `schema` - the page's effective schema with the admin's field settings applied (see
// fieldSettings.js; defaults to the built-in one); `skipField(field)` - fields not to require here
// (e.g. ones an Intern isn't allowed to fill, when an Intern is sending the draft on).
export const validateState = (state, pageType, { schema = schemas[pageType], skipField } = {}) => {
  const errors = [];
  const invalidFields = {};
  if (!schema) return { isValid: true, errors, invalidFields };

  schema.sections.forEach(sec => {
    sec.fields.forEach(field => {
      if (!field.required || skipField?.(field)) return;
      if (!fieldPasses(state, field)) {
        invalidFields[field.key] = true;
        if (field.type === 'REPEATER') {
          const count = (state[field.key] || []).filter(row => isRowFilled(row, field.subfields)).length;
          errors.push(`"${field.label}" requires at least ${field.minItems || 1} item(s), found ${count} (${sec.title}).`);
        } else {
          errors.push(requiredMessage(state, field, sec));
        }
      }
    });
  });

  return {
    isValid: errors.length === 0,
    errors,
    invalidFields
  };
};

// Like validateState, but treats every AI-assisted field as irrelevant regardless of its own
// `required` flag — used to gate the Intern's "Generate All AI Fields" button, which by
// definition must be clickable before any AI field has content. validateState (used for the
// final Download/Validate flow) still requires AI fields once they've actually been generated.
// Same options as validateState.
export const validateFactsOnly = (state, pageType, { schema = schemas[pageType], skipField } = {}) => {
  const errors = [];
  const invalidFields = {};
  if (!schema) return { isValid: true, errors, invalidFields };

  schema.sections.forEach(sec => {
    sec.fields.forEach(field => {
      if (!field.required || field.aiAssist || skipField?.(field)) return;
      if (!fieldPasses(state, field)) {
        invalidFields[field.key] = true;
        if (field.type === 'REPEATER') {
          const count = (state[field.key] || []).filter(row => isRowFilled(row, field.subfields)).length;
          errors.push(`"${field.label}" requires at least ${field.minItems || 1} item(s), found ${count} (${sec.title}).`);
        } else {
          errors.push(requiredMessage(state, field, sec));
        }
      }
    });
  });

  return {
    isValid: errors.length === 0,
    errors,
    invalidFields
  };
};

// Computes the completion percentage of required fields. `isFieldRelevant` (defaults to counting
// everything) lets a caller exclude fields the current viewer has no say over right now — e.g. an
// Intern's AI-generated fields, which stay empty until generation and aren't theirs to fill —
// so "100%" means "done with what's actually mine to do" rather than "the whole document exists."
export const calculateProgress = (state, pageType, isFieldRelevant = () => true, schema = schemas[pageType]) => {
  if (!schema) return 0;

  let requiredCount = 0;
  let passedCount = 0;

  schema.sections.forEach(sec => {
    sec.fields.forEach(field => {
      if (!field.required || !isFieldRelevant(field)) return;
      requiredCount++;
      if (fieldPasses(state, field)) passedCount++;
    });
  });

  if (requiredCount === 0) return 100;
  return Math.round((passedCount / requiredCount) * 100);
};

// Gets the completion state of a section: 'empty' | 'partial' | 'complete'. Same `isFieldRelevant`
// convention as calculateProgress above.
export const getSectionStatus = (state, section, isFieldRelevant = () => true) => {
  let hasAnyFilled = false;
  let hasAllRequiredFilled = true;
  let requiredCount = 0;

  section.fields.forEach(field => {
    const val = state[field.key];
    let isFilled;
    if (field.type === 'REPEATER') {
      isFilled = (val || []).some(row => isRowFilled(row, field.subfields));
    } else if (field.type === 'RICH_TEXT') {
      isFilled = !isRichTextEmpty(val);
    } else {
      isFilled = !!val && String(val).trim() !== '';
    }

    if (isFilled) hasAnyFilled = true;

    if (field.required && isFieldRelevant(field)) {
      requiredCount++;
      if (!fieldPasses(state, field)) hasAllRequiredFilled = false;
    }
  });

  if (requiredCount === 0) {
    return hasAnyFilled ? 'complete' : 'empty';
  }
  if (!hasAnyFilled) return 'empty';
  return hasAllRequiredFilled ? 'complete' : 'partial';
};
