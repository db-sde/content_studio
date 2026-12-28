import { getJSON, postJSON, patchJSON } from './httpClient.js';

// The shared university and program list (see config/universities.js). Everyone reads it; adding and
// changing are Admin only.
export const listUniversities = () => getJSON('/api/universities').then(r => r.universities);

// `university`: { officialName, shortName, aliases, mode, modeNote }; changes may also set `status`.
export const addUniversity = (university) => postJSON('/api/universities', university).then(r => r.university);
export const updateUniversity = (id, changes) => patchJSON(`/api/universities/${id}`, changes).then(r => r.university);

// `program`: { program, specialization (empty = the program itself), mode }; changes may also set `status`.
export const listPrograms = (universityId) => getJSON(`/api/universities/${universityId}/programs`).then(r => r.programs);
export const addProgram = (universityId, program) => postJSON(`/api/universities/${universityId}/programs`, program).then(r => r.program);
export const updateProgram = (universityId, id, changes) => patchJSON(`/api/universities/${universityId}/programs/${id}`, changes).then(r => r.program);
