<script setup lang="ts">
import ChargingCenter from '../components/ChargingCenter.vue';
import WalletOverview from '../components/WalletOverview.vue';
import WalletLedger from '../components/WalletLedger.vue';
import SandboxWallet from '../components/SandboxWallet.vue';
import { ensureWalletPlan, walletPlan } from '../services/wallet-plan';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { computed, ref, watch } from 'vue';
import {
  ArrowUpRight,
  Bell,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Gift,
  Heart,
  HelpCircle,
  Image,
  LockKeyhole,
  Mail,
  MessageCircle,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  UserRound,
  Users,
  Wallet,
} from '@lucide/vue';
import { app, navigate, back, businessClient } from '../../../../packages/web-shared/src/store';
import '../styles/personal.css';

const page = computed(() => app.route.page),
  tab = ref(''),
  search = ref(''),
  expanded = ref<number | null>(null),
  detail = ref(''),
  reportReason = ref('');
const titles: Record<string, string> = {
  moments: '关注动态',
  likesCollect: '赞与收集',
  newFollows: '新增关注',
  commentsAt: '评论与提及',
  msgAdd: '新的对话',
  sysMessages: '系统消息',
  support: '帮助与反馈',
  supportChat: '在线客服',
  faq: '常见问题',
  supportTickets: '我的工单',
  wallet:'钱包', charging:'充电中心', chargingOrders:'充电记录', walletLedger:'电量明细',
  activityCenter: '活动中心',
  contract: '九日 · 契约',
  points: '积分中心',
  membership: '会员中心',
  inviteReward: '邀请奖励',
  withdrawal: '创作收益与提现',
  login: '绑定空间',
  register: '账号注册',
  forgot: '找回访问凭据',
  identity: '实名认证',
  cardReport: '举报作品',
  authorBlock: '作者黑名单',
  dressingStore: '个性装扮',
};
const descriptions: Record<string, string> = {
  moments: '关注作者后，在这里遇见他们的新作品。',
  likesCollect: '作品获得的点赞与收集，会汇集在这里。',
  newFollows: '与你相遇的新关注者。',
  commentsAt: '有关作品的讨论、回复与提及。',
  sysMessages: '作品审核、更新提醒与账号消息。',
};
const notificationPages = [
  'moments',
  'likesCollect',
  'newFollows',
  'commentsAt',
  'sysMessages',
];
const questions = [
  {
    title: '如何开始一段新的对话？',
    category: '对话',
    answer:
      '登录后，从发现页选择角色，打开角色详情开始聊天；也可以在创作页创建自己的角色。已有会话可在「消息」中继续。',
  },
  {
    title: '更换账户后，原来的记录会消失吗？',
    category: '账户',
    answer:
      '每个账户对应独立空间。更换账户不会将旧空间的角色和聊天带到新空间，原账户的已保存内容不会因此删除。',
  },
  {
    title: '如何备份角色和聊天记录？',
    category: '数据',
    answer: '前往「我的 → 账号与安全 → 导出我的数据」下载备份。请妥善保存文件，备份可能包含个人对话内容。',
  },
  {
    title: '模型会记住角色设定吗？',
    category: '对话',
    answer:
      '角色设定、所选身份面具、启用的角色记忆与保留的对话上下文会影响生成。长对话需要压缩时，请先确认关键事实保存在角色记忆中。',
  },
  {
    title: '为什么不能再次发送验证码？',
    category: '账户',
    answer:
      '同一邮箱两次发送需间隔 60 秒，每个 IP 每小时最多发送 20 次。达到限制时，请按页面提示的等待时间重试；同一网络下的设备可能共用一个 IP。验证码有效期为 5 分钟，请同时检查垃圾邮件。',
  },
  {
    title: '如何注册和登录？',
    category: '账户',
    answer:
      '填写 QQ 邮箱并设置密码，按页面提示完成邮箱验证，阅读并同意协议，确认已年满 18 周岁后即可注册。好友邀请码仅在注册时选填。注册后使用邮箱和密码登录。',
  },
];
const filteredQuestions = computed(() =>
  questions.filter(
    (q) =>
      (!search.value || `${q.title}${q.answer}`.includes(search.value)) &&
      (!tab.value || tab.value === '全部' || q.category === tab.value),
  ),
);
const currentRoles = computed(() =>
  app.data.roles.filter(
    (r) =>
      !search.value ||
      `${r.name}${r.subtitle}`
        .toLowerCase()
        .includes(search.value.toLowerCase()),
  ),
);
const emptyStore = computed(() => tab.value || '主题');
watch(
  page,
  () => {
    tab.value =
      page.value === 'membership'
        ? '兑换 CDK'
        : page.value === 'dressingStore'
          ? '推荐'
          : page.value === 'activityCenter'
            ? '活动'
            : page.value === 'points'
              ? '全部'
              : '';
    search.value = '';
    expanded.value = null;
    detail.value = '';
    reportReason.value = '';
  },
  { immediate: true },
);
watch(() => [app.key, page.value], () => { if (page.value === 'wallet') ensureWalletPlan(); }, { immediate: true });
</script>

<template>
  <section class="personal-page stack" :class="{
    'commerce-page': ['charging', 'chargingOrders', 'walletLedger'].includes(page),
    'wallet-ledger-page': page === 'walletLedger',
  }">
    <header v-if="page !== 'charging'" class="page-heading">
      <BackButton @click="back()" />
      <div>
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">{{ page === 'walletLedger' ? 'LEDGER' : 'STAY CONNECTED' }}</span>
        <h1>{{ titles[page] || '社区' }}</h1>
      </div>
    </header>

    <ChargingCenter v-if="page === 'charging' || page === 'chargingOrders'" :key="app.key + page" :history-only="page === 'chargingOrders'" />
    <WalletOverview v-else-if="page === 'wallet' && walletPlan?.billing" :key="app.key" embedded />
    <SandboxWallet v-else-if="page === 'wallet'" :key="app.key" />
    <WalletLedger v-else-if="page === 'walletLedger'" :key="app.key" standalone />
    <template v-else-if="notificationPages.includes(page)">
      <p class="muted">{{ descriptions[page] }}</p>
      <nav
        v-if="page === 'likesCollect' || page === 'commentsAt'"
        class="segmented"
      >
        <button
          v-for="item in page === 'likesCollect'
            ? ['点赞', '收集']
            : ['评论', '提及']"
          :key="item"
          :class="{
            active:
              tab === item ||
              (!tab && item === (page === 'likesCollect' ? '点赞' : '评论')),
          }"
          @click="tab = item"
        >
          {{ item }}
        </button>
      </nav>
      <div class="glass empty-state">
        <Users
          v-if="page === 'newFollows' || page === 'moments'"
          :size="32"
        /><Heart v-else-if="page === 'likesCollect'" :size="32" /><Bell
          v-else-if="page === 'sysMessages'"
          :size="32"
        /><MessageCircle v-else :size="32" />
        <h2>
          {{
            page === 'sysMessages'
              ? '还没有系统消息'
              : page === 'moments'
                ? '动态广场准备中'
                : page === 'newFollows'
                  ? '关注功能准备中'
                  : page === 'likesCollect'
                    ? '社区互动准备中'
                    : '讨论区准备中'
          }}
        </h2>
        <p>社区开放后，这里会显示与你有关的互动记录。</p>
        <button class="button quiet" @click="navigate('homeCore')">
          回到芯宇宙
        </button>
      </div>
    </template>

    <template v-else-if="page === 'msgAdd'"
      ><label class="search-field glass"
        ><Search :size="19" /><input
          v-model="search"
          aria-label="搜索我的角色"
          placeholder="搜索我的角色"
      /></label>
      <div v-if="currentRoles.length" class="glass panel stack">
        <button
          v-for="role in currentRoles"
          :key="role.id"
          class="settings-row"
          @click="navigate({ page: 'cardDetail', id: role.id })"
        >
          <span class="history-thumb"
            ><img v-if="role.cover" :src="role.cover" alt="" /><UserRound
              v-else
              :size="24" /></span
          ><span
            >{{ role.name
            }}<small>{{
              role.subtitle || '打开角色，开始新的对话'
            }}</small></span
          ><ChevronRight :size="18" />
        </button>
      </div>
      <div v-else class="glass empty-state">
        <MessageCircle :size="32" />
        <h2>{{ search ? '没有找到这个角色' : '先认识一个新角色' }}</h2>
        <p>创建角色后，就能和它开始对话。</p>
        <button class="button primary" @click="navigate('myCreation')">
          去创作
        </button>
      </div></template
    >

    <template v-else-if="page === 'points'"
      ><article class="glass balance-card">
        <Wallet :size="28" /><span>总积分</span><strong>—</strong>
        <p class="muted">积分服务暂未开放，当前没有可查询余额。</p>
      </article>
      <div class="stats-grid three-stats">
        <article
          v-for="name in ['订阅积分', '充值积分', '赠送积分']"
          :key="name"
          class="glass panel"
        >
          <span class="muted">{{ name }}</span
          ><strong>—</strong>
        </article>
      </div>
      <div class="toolbar">
        <h2>积分明细</h2>
        <button class="button quiet" @click="navigate('membership')">
          会员与充值 <ChevronRight :size="15" />
        </button>
      </div>
      <nav class="segmented scroll-tabs">
        <button
          v-for="item in ['全部', '收入', '消耗']"
          :key="item"
          :class="{ active: tab === item }"
          @click="tab = item"
        >
          {{ item }}
        </button>
      </nav>
      <div class="glass empty-state">
        <BookOpen :size="28" />
        <h2>暂无积分流水</h2>
        <p>积分服务开放后，可以在这里查看积分的收入和消费明细。</p>
      </div></template
    >

    <template v-else-if="page === 'membership'"
      ><article class="glass panel membership-card">
        <span class="eyebrow">MEMBERSHIP</span>
        <h2>给热爱更多可能</h2>
        <p class="muted">会员权益、有效期与购买方案尚未开放。</p>
        <span class="badge">敬请期待</span>
      </article>
      <nav class="segmented scroll-tabs">
        <button
          v-for="item in ['兑换 CDK', '积分充值', '会员充值']"
          :key="item"
          :class="{ active: tab === item }"
          @click="tab = item"
        >
          {{ item }}
        </button>
      </nav>
      <article class="glass panel stack">
        <template v-if="tab === '兑换 CDK'"
          ><h2>兑换权益</h2>
          <label class="field"
            >兑换码<input disabled placeholder="兑换功能暂未开放" /></label
          ><button class="button primary" disabled>兑换</button>
          <p class="muted small-note">
            兑换码与用于登录的 SK 不同，请勿在此输入 SK。
          </p></template
        ><template v-else
          ><ShoppingBag :size="30" />
          <h2>
            {{ tab === '积分充值' ? '充值方案准备中' : '会员方案准备中' }}
          </h2>
          <p class="muted">暂无上架方案，不会发起支付。</p>
          <button class="button primary" disabled>
            {{ tab === '积分充值' ? '充值积分' : '开通会员' }}
          </button></template
        >
      </article></template
    >

    <template v-else-if="page === 'contract'"
      ><article class="glass panel stack">
        <div class="toolbar">
          <CalendarDays :size="24" />
          <h2>九日 · 契约</h2>
          <span class="badge">尚未开放</span>
        </div>
        <p class="muted">与你约定，在每一个平常的日子相见。</p>
        <div class="checkin-grid">
          <div v-for="day in 9" :key="day" class="checkin-day">
            <span>第 {{ day }} 日</span><LockKeyhole :size="19" /><small
              >待开启</small
            >
          </div>
        </div>
        <button class="button primary" disabled>今日签到</button>
      </article>
      <article class="glass panel stack">
        <h2>签到奖励</h2>
        <p class="muted">
          普通签到和会员签到规则将在活动开放时公布。当前不会领取或发放积分。
        </p>
        <button class="button quiet" @click="navigate('membership')">
          会员中心 <ChevronRight :size="16" />
        </button></article
    ></template>

    <template v-else-if="page === 'inviteReward'"
      ><article class="glass panel stack">
        <Gift :size="30" />
        <h2>一起抵达新的宇宙</h2>
        <p class="muted">邀请计划准备中，暂未生成邀请码或邀请链接。</p>
        <div class="invite-code">尚未开放</div>
        <div class="toolbar">
          <button class="button" disabled>复制邀请码</button
          ><button class="button quiet" disabled>设置邀请码</button>
        </div>
        <button class="button primary" disabled>复制邀请链接</button>
      </article>
      <div class="stats-grid three-stats">
        <article
          v-for="label in ['已邀请', '奖励积分', '返利']"
          :key="label"
          class="glass panel"
        >
          <span class="muted">{{ label }}</span
          ><strong>—</strong>
        </article>
      </div>
      <h2>奖励记录</h2>
      <div class="glass empty-state">
        <BookOpen :size="28" />
        <p>暂无可查询的邀请奖励。</p>
      </div></template
    >

    <template v-else-if="page === 'withdrawal'"
      ><article class="glass balance-card">
        <Wallet :size="28" /><span>可提现收益</span><strong>—</strong>
        <p class="muted">创作收益与提现尚未开放。</p>
      </article>
      <article class="glass panel stack">
        <h2>提现申请</h2>
        <p class="muted">功能开放前不会收集银行卡或身份证信息。</p>
        <div class="settings-row">
          <span>收益账单</span><span class="muted">暂无数据</span>
        </div>
        <div class="settings-row">
          <span>结算规则</span><span class="muted">待公布</span>
        </div>
        <button class="button primary" disabled>提交提现申请</button>
      </article>
      <h2>申请记录</h2>
      <div class="glass empty-state">
        <BookOpen :size="27" />
        <p>暂无提现申请。</p>
      </div></template
    >

    <template v-else-if="page === 'activityCenter'"
      ><nav class="segmented">
        <button
          v-for="item in ['活动', '参与记录']"
          :key="item"
          :class="{ active: tab === item }"
          @click="tab = item"
        >
          {{ item }}
        </button>
      </nav>
      <article class="glass feature-entry">
        <div>
          <span class="eyebrow">CREATE & CONNECT</span>
          <h2>让想象被更多人看见</h2>
          <p class="muted">创作活动、分享计划与主题征集</p>
        </div>
        <Sparkles :size="28" />
      </article>
      <div class="glass empty-state">
        <Gift :size="31" />
        <h2>{{ tab === '活动' ? '新的活动正在路上' : '还没有参与记录' }}</h2>
        <p>
          {{
            tab === '活动'
              ? '活动和奖励规则会在开放后公布。'
              : '活动开放后，你的投稿、审核与奖励状态会显示在这里。'
          }}
        </p>
        <button class="button" disabled>
          {{ tab === '活动' ? '参与活动' : '领取奖励' }}
        </button>
      </div></template
    >

    <template v-else-if="page === 'dressingStore'"
      ><nav class="segmented scroll-tabs">
        <button
          v-for="item in [
            '推荐',
            '主题',
            '字体',
            '卡面特效',
            '聊天气泡',
            '聊天背景',
            '语音',
          ]"
          :key="item"
          :class="{ active: tab === item }"
          @click="tab = item"
        >
          {{ item }}
        </button>
      </nav>
      <article class="glass membership-card panel">
        <span class="eyebrow">YOUR STYLE, YOUR STORY</span>
        <h2>用喜欢的样子，打开故事。</h2>
        <p class="muted">个性装扮商店准备中，当前没有在售商品。</p>
      </article>
      <div class="glass empty-state">
        <ShoppingBag :size="32" />
        <h2>
          {{
            emptyStore === '推荐' ? '还没有上架的装扮' : `${emptyStore}准备中`
          }}
        </h2>
        <p>你仍然可以使用随心调，免费设置自己的配色和阅读外观。</p>
        <button class="button primary" @click="navigate('toneCustom')">
          打开随心调
        </button>
      </div></template
    >

    <template v-else-if="page === 'support' || page === 'faq'"
      ><template v-if="page === 'support'"
        ><article class="glass panel stack">
          <HelpCircle :size="28" />
          <h2>有什么可以帮到你？</h2>
          <p class="muted">先从常见问题找找答案。</p>
          <div class="toolbar">
            <button class="button" @click="navigate('supportTickets')">
              我的工单</button
            ><button class="button quiet" @click="navigate('supportChat')">
              在线客服
            </button>
          </div>
        </article></template
      ><label class="search-field glass"
        ><Search :size="19" /><input
          v-model="search"
          aria-label="搜索常见问题"
          placeholder="搜索问题或关键词"
      /></label>
      <nav class="segmented scroll-tabs">
        <button
          v-for="item in ['全部', '对话', '账户', '数据']"
          :key="item"
          :class="{ active: tab === item || (!tab && item === '全部') }"
          @click="tab = item"
        >
          {{ item }}
        </button>
      </nav>
      <div class="stack">
        <article
          v-for="(question, index) in filteredQuestions"
          :key="question.title"
          class="glass faq-item"
        >
          <button
            class="settings-row"
            :aria-expanded="expanded === index"
            @click="expanded = expanded === index ? null : index"
          >
            <span>{{ question.title }}</span
            ><ChevronDown :size="18" :class="{ rotated: expanded === index }" />
          </button>
          <p v-if="expanded === index" class="muted">{{ question.answer }}</p>
        </article>
        <div v-if="!filteredQuestions.length" class="glass empty-state">
          <Search :size="26" />
          <p>没有找到相关问题，试试其他关键词。</p>
        </div>
      </div></template
    >

    <template v-else-if="page === 'supportTickets'"
      ><article class="glass panel stack">
        <h2>我的工单</h2>
        <p class="muted">
          工单服务尚未开放。你可以先查阅常见问题，或联系向你提供 SK 的管理员。
        </p>
        <button class="button primary" disabled>提交工单</button
        ><button class="button quiet" @click="navigate('faq')">
          查看常见问题
        </button>
      </article>
      <div class="glass empty-state">
        <MessageCircle :size="31" />
        <h2>暂无工单记录</h2>
        <p>已提交的问题与后续回复将集中在这里。</p>
      </div></template
    >
    <template v-else-if="page === 'supportChat'"
      ><div class="glass empty-state">
        <MessageCircle :size="34" />
        <h2>在线客服尚未开放</h2>
        <p>当前不会发送消息，你可以先浏览帮助中心。</p>
        <button class="button" @click="navigate('faq')">查看常见问题</button>
      </div>
      <div class="glass support-composer">
        <button class="icon-button" aria-label="上传图片暂未开放" disabled>
          <Image :size="21" /></button
        ><input
          disabled
          aria-label="客服消息"
          placeholder="客服连接暂未开放"
        /><button class="button primary" disabled>发送</button>
      </div></template
    >

    <template
      v-else-if="page === 'identity'"
      ><article class="glass panel stack">
        <ShieldCheck :size="31" />
        <h2>实名核验尚未开放</h2>
        <p class="muted">这里不会收集或上传姓名、证件号码。注册不包含实名核验。</p>
        <button class="button primary" @click="navigate('login')">
          登录</button
        ><button class="button quiet" @click="navigate('accountSecurity')">
          账号与安全
        </button>
      </article></template
    >

    <template v-else-if="page === 'cardReport'"
      ><article class="glass panel stack">
        <h2>举报作品</h2>
        <p class="muted">
          举报受理尚未开放，以下分类仅供了解。当前不会提交报告。
        </p>
        <label class="field"
          >问题类型<select v-model="reportReason">
            <option value="" disabled>选择问题类型</option>
            <option
              v-for="reason in [
                '色情低俗',
                '暴力违法',
                '人身攻击',
                '虚假信息',
                '侵权抄袭',
                '其他',
              ]"
              :key="reason"
            >
              {{ reason }}
            </option>
          </select></label
        ><label class="field"
          >补充说明<textarea
            v-model="detail"
            rows="4"
            maxlength="500"
            placeholder="请勿填写个人敏感信息"
          /></label
        ><button class="button primary" disabled>提交举报</button
        ><button class="button quiet" @click="back()">返回作品</button>
      </article></template
    >
    <template v-else-if="page === 'authorBlock'"
      ><article class="glass panel stack">
        <ShieldCheck :size="30" />
        <h2>作者黑名单</h2>
        <p class="muted">
          社区与作者关系功能暂未开放。开放后可以在这里查看和解除屏蔽，屏蔽作品将从推荐与关注列表中隐藏。
        </p>
        <button class="button" disabled>屏蔽作者</button>
      </article>
      <div class="glass empty-state">
        <Users :size="28" />
        <p>暂无屏蔽记录。</p>
      </div></template
    >
  </section>
</template>

<style scoped>
.personal-page.wallet-ledger-page.stack { gap: 8px; }
.wallet-ledger-page > .page-heading { gap: 8px; margin: 0; }
.wallet-ledger-page > .page-heading h1 { margin: 0; }
</style>
