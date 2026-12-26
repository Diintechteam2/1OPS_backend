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
  if (!val) return '';

  if (val === 'all' || val === 'all departments') {
    return 'all';
  }

  // Check Video Editing, Sales, and HR/Operations BEFORE Engineering
  if (
    val === 'video_editing' ||
    val.includes('video') ||
    val.includes('editor') ||
    val.includes('editing') ||
    val.includes('creative') ||
    val.includes('media')
  ) {
    return 'video_editing';
  }

  if (
    val === 'sales' ||
    val.includes('sales') ||
    val.includes('calling') ||
    val.includes('lead') ||
    val.includes('tele') ||
    /\bbd\b/.test(val)
  ) {
    return 'sales';
  }

  if (
    val === 'hr_operations' ||
    /\bhr\b/.test(val) ||
    val.includes('human') ||
    val.includes('operation') ||
    val.includes('admin')
  ) {
    return 'hr_operations';
  }

  if (
    val === 'engineering' ||
    val.includes('engineer') ||
    val.includes('tech') ||
    /\bit\b/.test(val) ||
    /\bdev\b/.test(val) ||
    val.includes('developer') ||
    val.includes('software')
  ) {
    return 'engineering';
  }

  return val.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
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
