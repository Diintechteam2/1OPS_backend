const DEPARTMENT_OPTIONS = [
  { key: 'engineering', label: 'Engineering' },
  { key: 'sales', label: 'Sales / Calling' },
  { key: 'video_editing', label: 'Video Editing' },
  { key: 'hr_operations', label: 'HR & Operations' },
];

const BASE_MODULES = [
  'attendance',
  'tasks',
  'work_reports',
  'leaves',
  'wfh',
  'corrections',
  'policies',
  'feedback',
  'training',
];

const normalizeDepartment = (rawDepartment = '') => {
  const val = String(rawDepartment || '').trim().toLowerCase();
  if (!val) return 'hr_operations';

  if (
    val === 'engineering' ||
    val.includes('engineer') ||
    val.includes('tech') ||
    val.includes('it') ||
    val.includes('dev') ||
    val.includes('software')
  ) {
    return 'engineering';
  }

  if (
    val === 'sales' ||
    val.includes('sales') ||
    val.includes('calling') ||
    val.includes('lead') ||
    val.includes('tele') ||
    val.includes('bd')
  ) {
    return 'sales';
  }

  if (
    val === 'video_editing' ||
    val.includes('video') ||
    val.includes('editor') ||
    val.includes('creative') ||
    val.includes('media')
  ) {
    return 'video_editing';
  }

  if (
    val === 'hr_operations' ||
    val.includes('hr') ||
    val.includes('human') ||
    val.includes('operation') ||
    val.includes('admin')
  ) {
    return 'hr_operations';
  }

  return 'hr_operations';
};

const getDefaultModulesForDepartment = (deptKey, role = 'employee') => {
  const modules = new Set(BASE_MODULES);

  if (deptKey === 'engineering' || role === 'admin') {
    modules.add('projects');
  }
  if (deptKey === 'sales') {
    modules.add('leads');
  }

  return Array.from(modules);
};

const resolveAllowedModules = (user) => {
  if (!user) return [...BASE_MODULES];
  const deptKey = normalizeDepartment(user.department);
  const defaults = getDefaultModulesForDepartment(deptKey, user.role);
  const custom = Array.isArray(user.customModules) ? user.customModules : [];
  return Array.from(new Set([...defaults, ...custom]));
};

module.exports = {
  DEPARTMENT_OPTIONS,
  BASE_MODULES,
  normalizeDepartment,
  getDefaultModulesForDepartment,
  resolveAllowedModules,
};
