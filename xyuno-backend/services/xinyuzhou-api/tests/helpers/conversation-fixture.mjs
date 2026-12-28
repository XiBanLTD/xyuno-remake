// A conversation created through the API, for the PG13 pagination tests that seed child rows directly in the database.
export async function createConversation(f,actor='alice'){
 const work=await f.call('POST','/api/v1/works',{kind:'character',name:'分页角色',content:{identity:'图书馆管理员',opening:'开场白'}},{actor});
 const conversation=await f.call('POST','/api/v1/conversations',{work_id:work.id,configuration_id:'test'},{actor});
 const anchor=(await f.db.query('SELECT id FROM messages WHERE conversation_id=$1 ORDER BY seq LIMIT 1',[conversation.id])).rows[0].id;
 return {conversation,anchor,path:'/api/v1/conversations/'+conversation.id};
}
