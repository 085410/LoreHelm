import { useTranslation } from 'react-i18next';

export function useTenantAdminCopy() {
  const { i18n } = useTranslation();
  return /^zh(?:-|$)/i.test(i18n.resolvedLanguage ?? i18n.language)
    ? {
        autoAdmin: '系统会自动创建该租户唯一的管理员账号，并生成初始密码。',
        details: '租户详情',
        title: '租户管理员账号',
        initial: '初始密码',
        record: '请记录初始密码并交给租户管理员。管理员自行改密后，此处仍只显示原始密码。',
        unavailable: '此租户没有可查看的初始密码。',
        failed: '暂时无法查看初始密码，请重试。',
        copyAccount: '一键复制账号信息',
        confirmClose: '确认已记录账号密码',
        confirmRecorded: '我已复制并记录下了【{{tenant}}】租户管理员的账号密码。',
        back: '返回',
        deleteTenant: '删除租户',
        deleteTenantConfirm:
          '永久删除「{{name}}」（租户 ID：{{slug}}）及其账号、智能体、MCP、分发权限、API 接入和本地数据。清理完成后，可使用同一个租户 ID 创建全新租户。',
        deleteTenantStarted: '已开始清理租户，完成后将释放租户 ID。',
        deleteTenantPending: '待永久清理',
        deleteTenantRunning: '清理中',
        deleteTenantRetry: '清理失败',
        deleteTenantConflict: '租户状态已变化，请刷新列表并确认租户已停用。',
        deleteTenantFailed: '删除租户失败，请重试。',
        profileSaveFailed: '保存租户信息失败，请重试。',
      }
    : {};
}
