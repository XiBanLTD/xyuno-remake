import { defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue';
import QRCode from 'qrcode';
import { Clock3 } from '@lucide/vue';

export type AlipayPage={kind:'alipay_page';url:string;expires_at:string};
export function validAlipayPage(action:AlipayPage,id:string,total?:number){
  try {
    const url=new URL(action.url);
    const fields=url.searchParams, names=[...fields.keys()];
    if(url.origin!=='https://openapi.alipay.com'||url.pathname!=='/gateway.do'||url.username||url.password||url.hash||
      new Set(names).size!==names.length||names.some(name=>!['app_id','method','charset','format','sign_type',
        'timestamp','version','biz_content','notify_url','sign'].includes(name))||
      fields.get('method')!=='alipay.trade.page.pay'||fields.get('sign_type')!=='RSA2'||!fields.get('sign'))return false;
    const biz=JSON.parse(fields.get('biz_content')||'');
    const expiry=Date.parse(action.expires_at);
    return total!==undefined&&biz.product_code==='FAST_INSTANT_TRADE_PAY'&&biz.qr_pay_mode==='4'&&
      'order_'+biz.out_trade_no===id&&biz.total_amount===(total/100).toFixed(2)&&expiry>Date.now()&&
      expiry===Date.parse(biz.time_expire.replace(' ','T')+'+08:00');
  }catch{return false;}
}

export const PaymentQr = defineComponent({
  props: {
    url: { type: String, required: true },
    expires: { type: String, required: true },
    channel: { type: String, required: true },
    embedded: Boolean,
    wechatAmount: String,
    alipayPage: Boolean,
    busy: Boolean,
    notice: String,
  },
  emits: ['check', 'close', 'poll'],
  setup(props, { emit }) {
    const expiresAt = Date.parse(props.expires);
    const remainingSeconds = () => Number.isFinite(expiresAt) ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0;
    const remaining = ref(remainingSeconds());
    const image = ref(''), error = ref('');
    let timer: number | undefined;
    let lastPoll = Date.now();
    let active = true;

    function tick() {
      remaining.value = remainingSeconds();
      if (remaining.value === 0) {
        window.clearInterval(timer);
        emit('poll');
      } else if (document.visibilityState === 'visible' && Date.now() - lastPoll >= 5000) {
        lastPoll = Date.now();
        emit('poll');
      }
    }

    function refreshVisibleCode() {
      if (document.visibilityState === 'visible' && remaining.value > 0) tick();
    }
    onMounted(async () => {
      if (props.wechatAmount) document.addEventListener('visibilitychange', refreshVisibleCode);
      if (remaining.value > 0) timer = window.setInterval(tick, 1000);
      else {
        emit('poll');
        if (props.wechatAmount) return;
      }
      if (props.alipayPage) return;
      try {
        const result = await QRCode.toDataURL(props.url, { width: 260, margin: 4 });
        if (active) image.value = result;
      } catch {
        if (active) error.value = '无法生成付款码，可关闭后在订单中重新打开。';
      }
    });
    onBeforeUnmount(() => {
      active = false;
      if (props.wechatAmount) document.removeEventListener('visibilitychange', refreshVisibleCode);
      window.clearInterval(timer);
    });

    const countdown = () => [Math.floor(remaining.value / 60), remaining.value % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
    return () => props.wechatAmount ? h('section', { class: 'payment-qr wechat-qr' }, [
      h('h2', { tabindex: -1, autofocus: true }, '扫码确认'),
      h('strong', { class: 'num' }, props.wechatAmount),
      remaining.value === 0
        ? h('p', { role: 'status' }, '付款码已过期，请查询原订单。')
        : error.value ? h('p', { role: 'alert' }, error.value)
        : props.alipayPage ? [
            h('p', '请打开支付宝「扫一扫」完成支付'),
            h('iframe', { src:props.url,title:'本笔支付宝订单付款码',class:'alipay-page',
              sandbox:'allow-scripts allow-forms allow-same-origin',referrerpolicy:'no-referrer',
              onError:()=>{error.value='付款码加载失败，请查询原订单。';} }),
            h('p',{class:'payment-qr-countdown'},['付款码剩余 ',h('b',{class:'num'},countdown())]),
            h('small','若未显示付款码，请查询原订单。'),
          ] : image.value ? [
            h('p', '请打开微信「扫一扫」完成支付'),
            h('img', { src: image.value, alt: '本笔微信订单付款码' }),
            h('p', { class: 'payment-qr-countdown' }, [
              h(Clock3, { size: 14, 'aria-hidden': true }), '付款码剩余 ', h('b', { class: 'num' }, countdown()),
            ]),
          ] : h('p', { role: 'status' }, '正在生成付款码…'),
      props.notice ? h('p', { role: 'status' }, props.notice) : null,
      h('div', { class: 'wechat-actions' }, [
        h('button', { type: 'button', class: 'button quiet', disabled: props.busy, onClick: () => emit('close') }, '返回'),
        h('button', { type: 'button', class: 'button primary', disabled: props.busy, onClick: () => emit('check') },
          remaining.value > 0 ? '我已支付，查到账' : '查询原订单'),
      ]),
    ]) : h('section', {
      class: 'stack payment-qr',
      ...(props.embedded ? {} : { role: 'dialog', 'aria-label': '订单付款码' }),
    }, [
      h('h3', '使用' + props.channel + '扫一扫'),
      remaining.value === 0
        ? h('p', { role: 'status' }, '付款码已过期，可核对原订单。')
        : image.value ? h('img', { src: image.value, alt: '本笔订单付款码' }) : null,
      remaining.value > 0 ? h('p', { class: 'payment-qr-countdown' }, '剩余 ' + countdown()) : null,
      error.value && remaining.value > 0 ? h('p', { role: 'alert' }, error.value) : null,
      props.notice ? h('p', { role: 'status' }, props.notice) : null,
      h('button', { type: 'button', class: 'button primary', disabled: props.busy, onClick: () => emit('check') }, '我已支付，查到账'),
      h('button', { type: 'button', class: 'button quiet', onClick: () => emit('close') }, '关闭付款码'),
    ]);
  },
});
