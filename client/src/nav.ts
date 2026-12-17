export type IconName =
  | 'grid'
  | 'users'
  | 'groups'
  | 'content'
  | 'studio'
  | 'jobs'
  | 'changes'
  | 'history'
  | 'connections'
  | 'settings'
  | 'licenses'

export type NavItem = {
  label: string
  to: string
  icon: IconName
}

export type NavSection = {
  label: string
  items: NavItem[]
}

export const navigation: NavSection[] = [
  {
    label: 'Overview',
    items: [
      { label: 'System Overview', to: '/overview', icon: 'grid' },
      { label: 'Users Overview', to: '/users', icon: 'users' },
      { label: 'Groups Overview', to: '/groups', icon: 'groups' },
      { label: 'Content Overview', to: '/content', icon: 'content' },
    ],
  },
  {
    label: 'Operations',
    items: [
      { label: 'Migration Studio', to: '/studio', icon: 'studio' },
      { label: 'Migration Jobs', to: '/jobs', icon: 'jobs' },
      { label: 'History and Activity', to: '/history', icon: 'history' },
    ],
  },
  {
    label: 'Change Tracking',
    items: [
      { label: 'Users tracking', to: '/changes/users', icon: 'users' },
      { label: 'Groups tracking', to: '/changes/groups', icon: 'groups' },
      { label: 'Content tracking', to: '/changes/content', icon: 'content' },
      { label: 'License tracking', to: '/changes/licenses', icon: 'licenses' },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { label: 'Connections', to: '/connections', icon: 'connections' },
      { label: 'Settings', to: '/settings', icon: 'settings' },
    ],
  },
]

export const navItems = navigation.flatMap((section) => section.items)

export const groupChangeTabs = [
  { value: '', label: 'All changes' },
  { value: 'groupCreated', label: 'Created' },
  { value: 'groupDeleted', label: 'Deleted' },
  { value: 'detailsChanged', label: 'Details changed' },
  { value: 'ownerChanged', label: 'Owner changed' },
  { value: 'memberAdded', label: 'Member added' },
  { value: 'memberRemoved', label: 'Member removed' },
  { value: 'itemAdded', label: 'Item shared' },
  { value: 'itemRemoved', label: 'Item unshared' },
] as const

export const licenseViewTabs = [
  { value: 'changes', label: 'Changes' },
  { value: 'unused', label: 'Unused' },
  { value: 'disabled', label: 'Disabled' },
  { value: 'totals', label: 'Totals' },
] as const
