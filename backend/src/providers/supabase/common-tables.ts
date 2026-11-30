/**
 * A curated seed list of table names common to Supabase / web-app schemas.
 *
 * This is a DISCOVERY SEED, not a source of findings. Its only job is to
 * bootstrap probing when the schema can't be enumerated: a name that exists is
 * confirmed by the server (a real count, or a 401/403 proving it exists), and a
 * name that doesn't exist either yields a PostgREST "perhaps you meant '…'"
 * hint pointing at a real neighbouring table, or is silently discarded. No
 * table is ever reported as exposed unless the anon role actually read it.
 *
 * Only ever used against targets the operator has confirmed they own/are
 * authorized to test.
 */
export const COMMON_TABLE_NAMES: readonly string[] = [
  // identity / users
  'users',
  'user',
  'profiles',
  'profile',
  'accounts',
  'account',
  'members',
  'member',
  'customers',
  'customer',
  'clients',
  'people',
  'persons',
  'contacts',
  'subscribers',
  'employees',
  'students',
  'teachers',
  'applicants',
  'candidates',
  'patients',
  'admins',
  'roles',
  'user_roles',
  'permissions',
  'teams',
  'team_members',
  'organizations',
  'orgs',
  'workspaces',
  'tenants',
  // auth-adjacent (app tables, not Supabase's protected auth schema)
  'sessions',
  'api_keys',
  'tokens',
  'invites',
  'invitations',
  // content
  'posts',
  'comments',
  'messages',
  'chats',
  'conversations',
  'notifications',
  'files',
  'documents',
  'uploads',
  'media',
  'images',
  'events',
  'logs',
  'audit_logs',
  'activity',
  'feedback',
  'reviews',
  'ratings',
  'favorites',
  'saved',
  'saved_items',
  'bookmarks',
  'settings',
  'preferences',
  'config',
  // commerce
  'orders',
  'order_items',
  'products',
  'items',
  'carts',
  'payments',
  'invoices',
  'transactions',
  'subscriptions',
  'plans',
  'prices',
  'coupons',
  'addresses',
  // domain-ish
  'universities',
  'schools',
  'courses',
  'programs',
  'departments',
  'categories',
  'tags',
  'posts_tags',
];
