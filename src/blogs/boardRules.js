import { BLOG_STAGES, waitsFor } from '../config/blogs.js';

// How the board sorts blogs (Board.jsx).
export const BOARD_TABS = [
  { key: 'all', name: 'All', stages: Object.keys(BLOG_STAGES).filter(stage => stage !== 'rejected') },
  { key: 'topics', name: 'Topics to approve', stages: ['topic_suggested'] },
  { key: 'drafting', name: 'Drafting', stages: ['topic_approved', 'drafting', 'checks'] },
  { key: 'senior', name: 'Senior review', stages: ['senior_review'] },
  { key: 'admin', name: 'Admin review', stages: ['admin_review'] },
  { key: 'wordpress', name: 'WordPress draft', stages: ['wp_draft'] },
  { key: 'published', name: 'Published', stages: ['published'] },
  { key: 'rejected', name: 'Rejected', stages: ['rejected'] }
];

// Whether a blog waits for this person. In Admin review that's the Admin. Before that it's whoever has the blog
// (the Admin too, when they write it themselves), or any Senior while nobody has it.
export function waitsForUser(blog, user) {
  const role = waitsFor(blog.stage);
  if (role === 'senior' && blog.senior_user_id) return blog.senior_user_id === user.id;
  return role === user.role;
}

export function withWhom(blog, user) {
  if (waitsForUser(blog, user)) return 'You';
  const role = waitsFor(blog.stage);
  if (role === 'admin') return 'Admin';
  return role === 'senior' ? blog.senior_name || 'Any Senior' : '–';
}
