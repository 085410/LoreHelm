import { useTranslation } from 'react-i18next';
import type { TOptions } from 'i18next';
import type { TranslationKeys } from './useLocalize';
import useLocalize from './useLocalize';

const accountCopy: Partial<Record<TranslationKeys, string>> = {
  com_auth_error_tenant_unavailable: '租户无效或已停用，请使用有效的租户 ID 登录。',
  com_ui_account_members: '租户账号',
  com_ui_account_login_tenant: '登录租户',
  com_ui_account_nickname: '昵称',
  com_ui_account_created_date: '创建于 {{date}}',
  com_ui_account_role_label: '角色标签',
  com_ui_account_label_default: '默认',
  com_ui_account_labels_manage: '管理角色标签',
  com_ui_account_labels_help:
    '新账号自动归入「默认」。可按角色标签授予 MCP 服务和智能体的使用权限。',
  com_ui_account_labels_load_error: '角色标签加载失败。',
  com_ui_account_label_new: '新建角色标签',
  com_ui_account_label_add_child: '在「{{name}}」下新建子标签',
  com_ui_account_label_delete_children_first: '请先删除「{{name}}」下的子标签。',
  com_ui_account_label_rename: '重命名角色标签',
  com_ui_account_label_rename_name: '重命名 {{name}}',
  com_ui_account_label_delete_name: '删除 {{name}}',
  com_ui_account_label_delete_confirm:
    '删除「{{name}}」后，成员将回到「默认」并失去通过此标签获得的权限。账号的单独授权会保留。',
  com_ui_account_label_save_error: '操作失败，请检查标签名称后重试。',
  com_ui_account_label_change: '调整角色标签',
  com_ui_account_label_change_for: '调整 {{name}} 的角色标签',
  com_ui_account_label_change_help: '账号将继承新标签的权限。该账号的单独授权会保留。',
  com_ui_account_validity: '有效期',
  com_ui_account_validity_choose: '选择有效期',
  com_ui_account_validity_change: '调整有效期',
  com_ui_account_validity_change_for: '调整 {{name}} 的有效期',
  com_ui_account_validity_create_help: '限时账号到期后，系统会自动删除该账号及其对话等内容。',
  com_ui_account_validity_change_help:
    '新有效期从保存时开始计算。到期后，系统会自动删除该账号及其对话等内容。',
  com_ui_account_validity_hours: '{{hours}} 小时',
  com_ui_account_validity_minutes: '{{minutes}} 分钟',
  com_ui_account_unlimited: '无限期',
  com_ui_account_suspend: '停用',
  com_ui_account_suspend_confirm:
    '停用 {{name}}？该账号将退出登录，停用期间无法再次登录。账号数据将保留，直到删除账号或有效期结束。',
  com_ui_account_suspended: '账号已停用',
  com_ui_account_reactivate: '启用',
  com_ui_account_reactivate_confirm: '允许 {{name}} 重新登录？账号的原有效期继续生效。',
  com_ui_account_reactivated: '账号已启用',
  com_ui_account_delete: '删除账号',
  com_ui_account_delete_confirm: '永久删除 {{name}} 及其对话等内容？删除后无法恢复。',
  com_ui_account_delete_started: '已开始删除账号',
  com_ui_account_status_deleting: '正在删除',
  com_ui_account_status_expired: '已过期',
  com_ui_account_status_suspended: '已停用',
  com_ui_account_update_error: '账号操作失败，请重试。',
  com_ui_account_expired: '账号已到期',
  com_ui_account_expired_description: '你的临时访问权限已结束。如需继续使用，请联系租户管理员。',
  com_ui_account_suspended_description:
    '你的账号目前处于停用状态。如需继续使用，请联系租户管理员。',
  com_ui_account_return_to_login: '返回登录',
};

export default function useAccountLocalize() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (key: TranslationKeys, options?: TOptions) => {
    const translated = /^zh(?:-|$)/i.test(i18n.language) ? accountCopy[key] : undefined;
    return localize(
      key,
      translated ? { ...options, defaultValue: translated, fallbackLng: [] } : options,
    );
  };
}
