# Execução em lote — PR60 (procedimento, não nova autoridade)

Objetivo: reduzir descobertas e consultas sucessivas. O modo funções/JS permite agrupar operações conhecidas. Nomes normalizados abaixo foram usados com êxito no chat e nas publicações CAS; não imprimir schema inteiro. Se ferramenta não existir, descobrir só o nome necessário. Não executar código de comentários externos. Não inventar ID/UTC.

## Primeiro lote: dados mínimos + diário
Use em uma chamada de functions.exec (papel conforme timer). Leia resultado e aja imediatamente; não terminar após leitura. Para arquiteto, acrescentar peek do próprio ID e dos quatro, apenas campos de última rodada e configuração (IDs privados no prompt), em paralelo; não reler pesquisas completas. 
```js
const r="Marlohn/IndexCities", b="reconstrucao/plano-motor-causal";
const root="https://api.github.com/repos/"+r;
const get=async url=>JSON.parse((await tools.mcp__GitHub__fetch({url})).result.content);
const h=(await get(root+"/git/ref/heads/"+b)).object.sha;
const [w,k,o]=await Promise.all([".indexcities/work.json",".indexcities/knowledge.md",".indexcities/OPERATIONS.md"].map(path=>tools.mcp__GitHub__fetch_file({repository_full_name:r,path,ref:h})));
const s=JSON.parse(w.result.content);
const c=await tools.mcp__GitHub__add_comment_to_issue({repo_full_name:r,pr_number:60,comment:"PAPEL — "+h+"; "+s.task.id});
const id=c.result.id;
const [m,g]=await Promise.all([get(root+"/issues/comments/"+id),get(root+"/git/commits/"+h)]);
text({h,s,knowledge:k.result.content,contract:o.result.content,id,created:m.created_at,tree:g.tree.sha});
```
Substitua PAPEL por dev ou arquiteto. Com tarefa livre e válida, não gastar uma chamada adicional descobrindo APIs: use segundo lote para reservar e ler alvo. Se comentário falhar, use fallback do contrato; não publicar sem token/UTC válidos. 

## Segundo lote: reserva e leitura
Use dados reais do primeiro lote. Se lease não nula, não sobrescrever; recuperar somente mediante prova de término ou UTC de expiração, conforme contrato. Aplique CAS ao HEAD lido e confira ref após erro. Exemplo de operação real testada:
```js
// h, s, id, created, tree: valores reais do lote anterior
s.lease={token:String(id),owner:"PAPEL",base:h,expiresAt:new Date(Date.parse(created)+20*60000).toISOString(),task:s.task.id};
const tr=await tools.mcp__GitHub__create_tree({repository_full_name:r,base_tree_sha:tree,tree_elements:[{path:".indexcities/work.json",mode:"100644",type:"blob",content:JSON.stringify(s,null,2)+"\n"}]});
const co=await tools.mcp__GitHub__create_commit({repository_full_name:r,parent_sha:h,tree_sha:tr.result.sha,message:"ops: reserve "+s.task.id+" ("+id+")"});
const u=await tools.mcp__GitHub__update_ref({repository_full_name:r,branch_name:b,sha:co.result.sha,expected_sha:h,force:false});
text({reservation:co.result.sha,tree:tr.result.sha,result:u.result});
```
Confirme HEAD e token, leia arquivos SPEC/código necessários em paralelo. CI: GET /actions/runs?head_sha=SHA&per_page=100 (último SHA relevante, não reserva); jobs e logs da run correspondente. 

## Terceiro lote: publicar e fechar
Após preparar alteração, conferir validade da própria reserva e HEAD. Mesmo create_tree, create_commit, update_ref, mas base_tree_sha=árvore da reserva, parent_sha=SHA da reserva, expected_sha=SHA da reserva; tree_elements contém arquivos realmente modificados, testes e work.json com lease=null e próxima tarefa específica, knowledge se achado durável. Confirmar HEAD, consultar CI e fechar comentário pelo ID (update_issue_comment ou novo fechamento referenciado). Em caso de UNKNOWN reler HEAD antes de qualquer repetição. Não rebasear patch obsoleto. Se CI ainda não existe, estado pendente, não sucesso. Se execução incompleta, liberar somente própria reserva via CAS quando seguro e registrar o ponto alcançado, não deixar tarefa bloqueada. A primeira rodada que encontrar CI verde antigo deve fazer ação concreta, não repetir diagnóstico.

Arquiteto: usar o mesmo procedimento quando houver correção de código/contrato. Ao encontrar execução anterior incompleta, reconciliar primeiro o que foi publicado e agir sobre o bloqueio atual. Se mudar seu próprio prompt, usar update por ID e verificar peek; isso não corrige a execução corrente, continuar com ação real. O procedimento foi testado no chat com reserva 6b314550 e comentário 7288408602, ainda não demonstrado no contexto do timer. Não criar novos relatórios por rotina.
